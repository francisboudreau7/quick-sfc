/**
 * Simulation (Phase 4e, docs/mockups/sim): runs a compiled program like the PLC, scan by scan.
 * Logix defaults: each pass of an SFC routine runs its active steps' actions, then fires the
 * true transitions once (a step activated in this pass waits for the next one); a step that
 * ends resets the outputs its actions wrote with `[:=]`. The main routine runs every scan; the
 * others when called. ST from src/st/parse.ts (Phase 6c). Pure: no DOM, no timers (the app calls scan()).
 */
import type { CompileResult } from "../compile.js";
import type { AoiDecl, TagType } from "../model/ast.js";
import { INTEGER, isFloat, isInteger, STRING_MAX, wrapInteger, type IntegerType } from "../model/types.js";
import { leaves, programTypes, shapeOf, typeTable, type Shape, type TypeTable } from "../model/structs.js";
import type { GAction, Graph, GraphId, GTransition } from "../model/graph.js";
import { chainPath, evaluate, parseExpr, truthy, type Env, type Expr, type Value } from "../st/expr.js";
import { bodies, parseST, targets, type Stmt } from "../st/parse.js";
import { parts, type LNode } from "../ladder/model.js";
import { ladderTargets, newStruct, rungTree, runRung, structMember, timer, type LadderHost, type PartState, type Struct } from "./ladder.js";

/** Logix's ST instructions on an FBD structure (6c): each one's structure. */
const FBD_INSTRUCTIONS: Readonly<Record<string, string>> = {
  TONR: "FBD_TIMER", TOFR: "FBD_TIMER", RTOR: "FBD_TIMER", CTUD: "FBD_COUNTER", OSRI: "FBD_ONESHOT", OSFI: "FBD_ONESHOT",
};
/** An FBD structure's members (lower case): set by the instruction, or the system's (hidden). */
const FBD_ROLE: Readonly<Record<string, "output" | "system">> = {
  enablein: "system", enableout: "system", status: "system",
  acc: "output", en: "output", tt: "output", dn: "output", cu: "output", cd: "output", ov: "output", un: "output", outputbit: "output",
};

export type { PartState } from "./ladder.js";

export interface SimTag {
  name: string;
  type: TagType;
  /** Read by the program, written by nothing: the user sets it. */
  input: boolean;
  value: Value;
  description?: string;
  /** An Add-On Instruction instance's local tag (Phase 6b): held, not listed. */
  hidden?: boolean;
}

export interface SimStep {
  routine: string;
  id: GraphId;
  name: string;
  active: boolean;
  /** Time active, ms (`.T`). */
  t: number;
  presetMs: number;
  count: number;
}

export interface TraceEvent {
  scan: number;
  /** ms */
  time: number;
  kind: "start" | "fire" | "hand" | "input" | "note";
  text: string;
}

/** A part of a condition as the diagram colors it (offsets in the condition text). */
export interface CondPart {
  from: number;
  to: number;
  value: boolean;
  /** An input tag: the diagram draws it as a button that toggles it. */
  input?: string;
  /** A comparison: the value of its tag (`count=7`). */
  label?: string;
  /** `NOT x` (docs/mockups/values, N3): the part is colored by what it does; the badge gives x's own value. */
  badge?: "0" | "1";
}

interface StepState {
  active: boolean;
  /** Activated in the last pass: its first scan comes next. */
  fresh: boolean;
  fs: boolean;
  t: number;
  count: number;
  tickScan: number;
}

interface Routine {
  name: string;
  kind: "sfc" | "st" | "ladder";
  graph?: Graph;
  st?: Stmt[];
  started: boolean;
  steps: Map<GraphId, StepState>;
  actions: Map<GAction, Stmt[]>;
  conds: Map<GraphId, Expr>;
  preds: Map<GraphId, GraphId[]>;
  succs: Map<GraphId, GraphId[]>;
  /** Stored (S) actions running: action → the step that started it. */
  stored: Map<GAction, string>;
  /** Actions that ran in the last pass (an L / P action that stops resets its `[:=]` outputs). */
  running: Set<GAction>;
  /** Ladder (Phase 5c): each rung's tree, and what each part did in the last scan. */
  rungs?: Array<LNode | undefined>;
  states?: Array<Map<LNode, PartState>>;
}

const MAX_TRACE = 400;

export class Simulator {
  scanMs = 100;
  time = 0;
  scans = 0;
  trace: TraceEvent[] = [];
  private tags = new Map<string, SimTag>();
  /** Timers and counters (lower-case name): their members. */
  private structs = new Map<string, Struct>();
  /** An OSRI / OSFI's InputBit at its last call (6c), by instance path. */
  private fbdHistory = new Map<string, boolean>();
  /** A CTUD's CUEnable and CDEnable at its last call (6c), by instance path. */
  private fbdCounts = new Map<string, { up: boolean; down: boolean }>();
  /** Arrays (Phase 6a-3): their number of elements, by name (lower case). */
  private dims = new Map<string, number>();
  private routines: Routine[] = [];
  private byName = new Map<string, Routine>();
  private stepByName = new Map<string, { r: Routine; id: GraphId; presetMs: number; name: string }>();
  private forced = new Set<string>();
  private pulses = new Set<string>();
  private noted = new Set<string>();
  private callDepth = 0;
  private outsideMain = false;
  /** Routines run in the last scan (lower case): the editor's rung rail. */
  private ran = new Set<string>();
  /** Add-On Instructions (Phase 6b), by name (lower case): their declaration and routines. */
  private aois = new Map<string, { decl: AoiDecl; routines: Map<string, Routine> }>();
  /**
   * While an Add-On Instruction runs: its names (lower case) → the paths they stand for
   * (`busy` → `k1.busy`, an InOut parameter → the call's argument), and its routines.
   */
  private scope: { names: Map<string, string>; routines: Map<string, Routine> } | undefined;
  /** An instance's alias parameters (lower case): `s1.inp_fault` → `s1.inputs.9`. */
  private aliasPaths = new Map<string, string>();

  constructor(private readonly result: CompileResult) {
    this.reset();
  }

  reset(): void {
    this.time = 0;
    this.scans = 0;
    this.trace = [];
    this.forced.clear();
    this.pulses.clear();
    this.noted.clear();
    this.routines = [];
    this.byName.clear();
    this.stepByName.clear();
    const written = new Set<string>();
    this.scope = undefined;
    this.aois.clear();
    this.aliasPaths.clear();
    for (const decl of this.result.program.aois ?? []) {
      const routines = new Map<string, Routine>();
      for (const node of decl.routines) {
        const r = newRoutine(node.name.text, node.kind);
        if (node.kind === "st") r.st = parseST(node.body.map((l) => l.text), node.body[0]?.span.line ?? 1);
        else {
          r.rungs = node.rungs.map(rungTree);
          r.states = r.rungs.map(() => new Map());
        }
        routines.set(node.name.text.toLowerCase(), r);
      }
      this.aois.set(decl.name.text.toLowerCase(), { decl, routines });
    }
    for (const cr of this.result.routines) {
      const r = newRoutine(cr.name, cr.kind);
      if (cr.kind === "st" && cr.node.kind === "st") {
        r.st = parseST(cr.node.body.map((l) => l.text), cr.node.body[0]?.span.line ?? 1);
        targets(r.st, written);
      } else if (cr.node.kind === "ladder") {
        r.rungs = cr.node.rungs.map(rungTree);
        r.states = r.rungs.map(() => new Map());
        ladderTargets(r.rungs, written);
      } else if (cr.graph) {
        const g = cr.graph;
        r.graph = g;
        for (const s of g.steps) {
          r.steps.set(s.id, { active: false, fresh: false, fs: false, t: 0, count: 0, tickScan: -1 });
          this.stepByName.set(s.name.toLowerCase(), { r, id: s.id, presetMs: s.presetMs, name: s.name });
          for (const a of s.actions) {
            const stmts = parseST(a.lines, a.node.lines?.[0]?.span.line ?? s.node.span.line);
            r.actions.set(a, stmts);
            targets(stmts, written);
          }
        }
        for (const t of g.transitions) {
          r.conds.set(t.id, parseExpr(t.condition));
          r.preds.set(t.id, preds(g, t.id));
          r.succs.set(t.id, succs(g, t.id));
        }
      }
      this.routines.push(r);
      this.byName.set(r.name.toLowerCase(), r);
    }
    this.tags.clear();
    this.structs.clear();
    this.fbdHistory.clear();
    this.fbdCounts.clear();
    this.dims.clear();
    const types = typeTable(programTypes(this.result.program));
    for (const t of this.result.tags) {
      // a MESSAGE is carried, not simulated: its members read 0 (MSG notes it)
      if (t.type === "SFC_STEP" || t.type === "SFC_ACTION" || t.type === "MESSAGE" || t.type === "MODULE") continue;
      if (t.dims !== undefined || t.type === "STRUCT") {
        // an array or a structure (Phase 6a-3, 6a-4): each leaf a tag of its own, `levels[0]`,
        // `pump1.speed`, `l1.pumps[1].speed`…, its value from the tag's value lines
        if (t.dims !== undefined) this.dims.set(t.name.toLowerCase(), t.dims);
        const shape: Shape = { type: t.type };
        if (t.udt !== undefined) shape.udt = t.udt;
        if (t.dims !== undefined) shape.dims = t.dims;
        const given = new Map<string, number | string>([
          ...(t.elements ?? []).map((e): [string, number | string] => [`[${e.index}]`, e.value]),
          ...(t.values ?? []).map((v): [string, number | string] => [v.path.toLowerCase(), v.value]),
        ]);
        const base = t.name.toLowerCase();
        const aoi = t.udt !== undefined ? this.aois.get(t.udt.toLowerCase()) : undefined;
        if (aoi) {
          // an Add-On Instruction's instance, or an array of them (Phase 6b)
          const prefixes = t.dims !== undefined ? [...Array(t.dims).keys()].map((i) => `[${i}]`) : [""];
          for (const rel of prefixes) {
            const mine = new Map([...given].filter(([k]) => rel === "" || k.startsWith(`${rel}.`)).map(([k, v]) => [k.slice(rel.length).replace(/^\./, ""), v]));
            this.addInstance(`${t.name}${rel}`, aoi.decl, mine, false, types, t.description, written);
          }
          continue;
        }
        this.structAliases(t.name, shape, types);
        for (const leaf of leaves(types, shape)) {
          const name = leaf.path.startsWith("[") ? `${t.name}${leaf.path}` : `${t.name}.${leaf.path}`;
          const member = /\w+$/.exec(leaf.path)?.[0].toLowerCase() ?? "";
          const fbd = leaf.owner?.builtin ? FBD_ROLE[member] : undefined;
          // an FBD structure (6c): EnableIn starts set (Logix's default)
          const e = given.get(leaf.path.toLowerCase()) ?? (fbd === "system" && member === "enablein" ? 1 : undefined);
          const timerLike = leaf.type === "TIMER" || leaf.type === "COUNTER";
          if (timerLike) this.structs.set(name.toLowerCase(), newStruct(leaf.type as "TIMER" | "COUNTER", typeof e === "number" ? e : 0));
          const v: Value = leaf.type === "BOOL" ? !!e : leaf.type === "STRING" ? (typeof e === "string" ? e : "") : typeof e === "number" ? e : 0;
          // an FBD structure's outputs are the instruction's; its system members are hidden
          const input = !timerLike && fbd !== "output" && fbd !== "system" && !written.has(base) && !written.has(name.toLowerCase());
          const tag: SimTag = { name, type: leaf.type, input, value: v };
          if (fbd === "system") tag.hidden = true;
          if (t.description) tag.description = t.description;
          this.tags.set(name.toLowerCase(), tag);
        }
        continue;
      }
      if (t.type === "TIMER" || t.type === "COUNTER") this.structs.set(t.name.toLowerCase(), newStruct(t.type, t.initial ?? 0));
      const v: Value = t.type === "BOOL" ? !!(t.initial ?? 0) : t.type === "STRING" ? (t.initialText ?? "") : (t.initial ?? 0);
      const timerLike = t.type === "TIMER" || t.type === "COUNTER";
      const tag: SimTag = { name: t.name, type: t.type, input: !timerLike && !written.has(t.name.toLowerCase()), value: v };
      if (t.description) tag.description = t.description;
      this.tags.set(t.name.toLowerCase(), tag);
    }
    this.outsideMain = !!this.result.program.uses?.some((u) => u.main);
  }

  // ---- reading ----------------------------------------------------------------------------

  tagList(): SimTag[] {
    // a timer or counter shows its accumulated value
    for (const [k, s] of this.structs) {
      const t = this.tags.get(k);
      if (t) t.value = s.acc;
    }
    return [...this.tags.values()].filter((t) => !t.hidden);
  }

  /**
   * A ladder routine's last scan, for the drawing: per rung, the state of each part in the
   * order of `parts(tree)` (the drawing walks the same tree).
   */
  ladderState(routine: string): Array<PartState[] | undefined> {
    const r = this.byName.get(routine.toLowerCase());
    if (!r?.rungs) return [];
    return r.rungs.map((t, i) => (t ? [...parts(t)].map((p) => r.states![i]!.get(p) ?? { power: false }) : undefined));
  }

  /** Whether the routine ran in the last scan. */
  ranLastScan(routine: string): boolean {
    return this.ran.has(routine.toLowerCase());
  }

  /**
   * A tag or member's value as the code reads it (`run`, `blink.DN`, `fill.T`, lower case or
   * not), with whether it is a Boolean; undefined for a name that is no tag, member or step.
   */
  valueOf(path: string): { value: Value; bool: boolean; timer?: boolean } | undefined {
    // an instance's alias parameter shows its target (`k.Inp_Stop` → `k.inputs.2`)
    const p = this.resolve(path.toLowerCase());
    const bit = this.tags.has(p) ? undefined : this.bitOf(p);
    if (bit) return { value: ((BigInt(Math.trunc(Number(bit.tag.value))) >> BigInt(bit.bit)) & 1n) === 1n, bool: true };
    const tag = this.tags.get(p);
    const s0 = this.structs.get(p);
    if (s0) return { value: s0.acc, bool: false, timer: s0.type === "TIMER" };
    if (tag) return { value: tag.value, bool: tag.type === "BOOL" };
    const dot = p.indexOf(".");
    if (dot < 0) return undefined;
    const base = p.slice(0, dot);
    const member = p.slice(dot + 1);
    const s = this.structs.get(base);
    if (s) {
      const v = structMember(s, member);
      return v === undefined ? undefined : { value: v, bool: typeof v === "boolean" };
    }
    const step = this.stepByName.get(base);
    if (!step || !["x", "fs", "t", "dn", "pre", "count"].includes(member)) return undefined;
    const v = this.env(step.r, undefined).get(p);
    return { value: v, bool: typeof v === "boolean" };
  }

  /**
   * For the tests (SPEC §7.8): the condition's value now. A step's name alone is whether it is
   * active. `problem`: a name, a member or an index that doesn't exist, or a condition that is no
   * Boolean; `values`: what each name in it is, for the message of a failure.
   */
  check(e: Expr): { value: Value; values: string[]; problem?: string } {
    const env = this.env(this.routines[0]!, undefined);
    const values: string[] = [];
    const seen = new Set<string>();
    let problem: string | undefined;
    const read = (path: string, text: string): void => {
      if (seen.has(path)) return;
      seen.add(path);
      const step = this.stepByName.get(path);
      if (step) {
        const s = step.r.steps.get(step.id)!;
        values.push(`${step.name} is ${s.active ? "active" : "not active"}`);
        return;
      }
      const base = path.slice(0, path.lastIndexOf("."));
      const known = this.valueOf(path) !== undefined || (/\.(len|data)$/.test(path) && typeof this.tags.get(this.resolve(base))?.value === "string");
      if (known) values.push(`${text} = ${fmt(env.get(path))}`);
      else problem ??= `\`${text}\` isn't a tag, a step or a member of one`;
    };
    // a step's name alone: `fill` reads `fill.X`
    const names = (x: Expr): Expr => {
      switch (x.k) {
        case "var":
          read(x.path, x.text);
          return this.stepByName.has(x.path) ? { ...x, path: `${x.path}.x` } : x;
        case "elem":
          x.parts.forEach((p) => typeof p !== "string" && names(p));
          read(chainPath(x.parts, env).toLowerCase(), chainPath(x.parts, env));
          return x;
        case "not":
        case "neg":
          return { ...x, a: names(x.a) };
        case "bin":
        case "cmp":
          return { ...x, a: names(x.a), b: names(x.b) };
        case "fn":
          return { ...x, args: x.args.map(names) };
        default:
          return x;
      }
    };
    const value = evaluate(names(e), env);
    return problem === undefined ? { value, values } : { value, values, problem };
  }

  /** Whether a step became active in the last scan: its actions haven't run yet. */
  justActivated(): boolean {
    return this.routines.some((r) => [...r.steps.values()].some((s) => s.active && s.fresh));
  }

  /** Why a test can't set `path` (an element or a member too), or undefined; `boolean`: it must be a BOOL. */
  cantSet(path: string, boolean = false): string | undefined {
    const p = this.resolve(path.toLowerCase());
    const t = this.tags.get(p);
    const bit = !t && !!this.bitOf(p);
    if (this.structs.has(p) || (!t && !bit)) return `\`${path}\` can't be set: only a tag, an element or a structure's member can`;
    if (boolean && t?.type !== "BOOL") return `\`${path}\` is ${t ? `a ${t.type}` : "a bit of a number"}: only a BOOL can be pulsed`;
    return undefined;
  }

  /** Whether a tag is set by the user (an input). */
  isInput(name: string): boolean {
    return !!this.tags.get(name.toLowerCase())?.input;
  }

  stepList(): SimStep[] {
    const out: SimStep[] = [];
    for (const r of this.routines) {
      if (!r.graph) continue;
      for (const s of r.graph.steps) {
        const st = r.steps.get(s.id)!;
        out.push({ routine: r.name, id: s.id, name: s.name, active: st.active, t: st.t, presetMs: s.presetMs, count: st.count });
      }
    }
    return out;
  }

  /** Whether the transition can fire now (every step before it active) and its condition's value. */
  transition(routine: string, id: GraphId): { enabled: boolean; value: boolean } {
    const r = this.byName.get(routine.toLowerCase());
    if (!r?.graph) return { enabled: false, value: false };
    const enabled = (r.preds.get(id) ?? []).every((p) => r.steps.get(p)?.active);
    const c = r.conds.get(id);
    return { enabled, value: c ? truthy(evaluate(c, this.env(r, id))) : false };
  }

  /** The parts of a transition's condition (its text in the diagram), each true or false. */
  conditionParts(routine: string, id: GraphId): CondPart[] {
    const r = this.byName.get(routine.toLowerCase());
    const e = r?.conds.get(id);
    if (!r || !e) return [];
    const env = this.env(r, id);
    const out: CondPart[] = [];
    const text = r.graph?.transitions.find((t) => t.id === id)?.condition ?? "";
    const walk = (x: Expr): void => {
      switch (x.k) {
        case "var": {
          const p: CondPart = { from: x.from, to: x.to, value: truthy(env.get(x.path)) };
          const tag = this.tags.get(x.path);
          if (tag?.input && tag.type === "BOOL") p.input = tag.name;
          out.push(p);
          return;
        }
        case "after":
          out.push({ from: x.from, to: x.to, value: truthy(evaluate(x, env)) });
          return;
        case "cmp": {
          const p: CondPart = { from: x.from, to: x.to, value: truthy(evaluate(x, env)) };
          const v = x.a.k === "var" ? x.a : x.b.k === "var" ? x.b : undefined;
          if (v) p.label = `${v.text}=${fmt(env.get(v.path))}`;
          out.push(p);
          return;
        }
        case "not": {
          // NOT x: one part from NOT to x, true when x is false, and x's own value as a badge
          const m = x.a.k === "var" ? /NOT\s+$/i.exec(text.slice(0, x.a.from)) : null;
          if (x.a.k === "var" && m) {
            const v = truthy(env.get(x.a.path));
            const p: CondPart = { from: m.index, to: x.a.to, value: !v, badge: v ? "1" : "0" };
            const tag = this.tags.get(x.a.path);
            if (tag?.input && tag.type === "BOOL") p.input = tag.name;
            out.push(p);
            return;
          }
          walk(x.a);
          return;
        }
        case "bin":
          if (x.op === "AND" || x.op === "OR" || x.op === "XOR") {
            walk(x.a);
            walk(x.b);
          }
          return;
        default:
      }
    };
    walk(e);
    return out;
  }

  // ---- acting -----------------------------------------------------------------------------

  setTag(name: string, value: Value): void {
    const path = this.resolve(name.toLowerCase());
    const t = this.tags.get(path);
    if (!t) {
      // an alias of a bit (`k.Inp_Stop`): sets the bit of its target
      if (this.bitOf(path)) {
        this.writeAt(path, value);
        this.log("input", `you set ${name} = ${fmt(truthy(value))}`);
      }
      return;
    }
    const c = coerce(t.type, value);
    t.value = c.value;
    this.log("input", `you set ${t.name} = ${fmt(t.value)}`);
    if (c.overflow) this.overflowNote(t.name, t.type, value);
  }

  toggle(name: string): void {
    const t = this.tags.get(name.toLowerCase());
    if (t) this.setTag(t.name, t.type === "BOOL" ? !t.value : t.value);
  }

  /** 1 for one scan (a push button). */
  pulse(name: string): void {
    const t = this.tags.get(name.toLowerCase());
    if (!t || t.type !== "BOOL") return;
    t.value = true;
    this.pulses.add(name.toLowerCase());
    this.log("input", `you pressed ${t.name} (one scan)`);
  }

  /** Fires a transition on the next scan, whatever its condition. Returns why it can't, if it can't. */
  fire(routine: string, id: GraphId): string | undefined {
    const r = this.byName.get(routine.toLowerCase());
    const t = r?.graph?.transitions.find((x) => x.id === id);
    if (!r || !t) return "no such transition";
    const missing = (r.preds.get(id) ?? []).filter((p) => !r.steps.get(p)?.active);
    if (missing.length) {
      const names = missing.map((p) => r.graph!.steps.find((s) => s.id === p)!.name);
      return `${names.join(" and ")} must be active`;
    }
    this.forced.add(`${r.name}/${id}`);
    return undefined;
  }

  /** One scan. */
  scan(): void {
    this.scans++;
    this.ran.clear();
    const main = this.routines[0];
    if (!main) return;
    if (this.outsideMain) {
      // the main routine is not in the file: every SFC routine runs each scan
      for (const r of this.routines) if (r.kind === "sfc") this.run(r);
    } else this.run(main);
    this.time += this.scanMs;
    for (const p of this.pulses) {
      const t = this.tags.get(p);
      if (t) t.value = false;
    }
    this.pulses.clear();
  }

  // ---- running ----------------------------------------------------------------------------

  private run(r: Routine): void {
    if (this.callDepth > 8) return;
    if (!this.scope) this.ran.add(r.name.toLowerCase());
    this.callDepth++;
    try {
      if (r.kind === "st") this.exec(r.st ?? [], r, undefined);
      else if (r.kind === "ladder") this.ladder(r);
      else this.pass(r);
    } finally {
      this.callDepth--;
    }
  }

  private pass(r: Routine): void {
    const g = r.graph!;
    if (!r.started) {
      r.started = true;
      for (const s of g.steps) if (s.initial) this.activate(r, s.id);
      this.log("start", `${r.name} starts at ${g.steps.filter((s) => s.initial).map((s) => s.name).join(", ")}`);
    }
    // 1. the active steps: timers, then their actions
    for (const s of g.steps) {
      const st = r.steps.get(s.id)!;
      if (!st.active) continue;
      if (st.tickScan !== this.scans) {
        if (st.fresh) {
          st.fresh = false;
          st.fs = true;
          st.t = 0;
        } else {
          st.fs = false;
          st.t += this.scanMs;
        }
        st.tickScan = this.scans;
      }
      for (const a of s.actions) {
        const run =
          a.qualifier === "N" ||
          a.qualifier === "R" ||
          (a.qualifier === "P" && st.fs) ||
          (a.qualifier === "L" && st.t < (a.timeMs ?? 0)) ||
          (a.qualifier === "D" && st.t >= (a.timeMs ?? 0));
        if (a.qualifier === "S") {
          if (!r.stored.has(a)) r.stored.set(a, s.name);
          continue;
        }
        if (!run) {
          // an action that stops while its step stays active (L time up, P after its scan)
          if (r.running.delete(a)) for (const t of nonRetentive(r.actions.get(a) ?? [])) this.write(t, false);
          continue;
        }
        r.running.add(a);
        if (a.qualifier === "R") this.resetStored(r.actions.get(a) ?? []);
        this.exec(r.actions.get(a) ?? [], r, s.id);
      }
    }
    // 2. the stored actions, still running after their step
    for (const [a] of r.stored) this.exec(r.actions.get(a) ?? [], r, undefined);
    // 3. the transitions, once (a step activated now waits for the next pass)
    const touched = new Set<GraphId>();
    for (const t of g.transitions) {
      const ps = r.preds.get(t.id)!;
      if (!ps.length || ps.some((p) => touched.has(p) || !r.steps.get(p)!.active)) continue;
      const key = `${r.name}/${t.id}`;
      const byHand = this.forced.delete(key);
      if (!byHand && !truthy(evaluate(r.conds.get(t.id)!, this.env(r, t.id)))) continue;
      const to = r.succs.get(t.id)!;
      for (const p of ps) {
        this.deactivate(r, p);
        touched.add(p);
      }
      for (const n of to) {
        this.activate(r, n);
        touched.add(n);
      }
      const names = (ids: GraphId[]) => ids.map((id) => g.steps.find((s) => s.id === id)!.name).join(", ");
      this.log(byHand ? "hand" : "fire", `${byHand ? "by hand: " : ""}-- ${shown(t)} fires: ${names(ps)} → ${names(to)}`);
    }
  }

  private activate(r: Routine, id: GraphId): void {
    const st = r.steps.get(id)!;
    st.active = true;
    st.fresh = true;
    st.count++;
  }

  /** The step's last scan: outputs written with `[:=]` by its actions go back to 0. */
  private deactivate(r: Routine, id: GraphId): void {
    const st = r.steps.get(id)!;
    st.active = false;
    st.fs = false;
    const s = r.graph!.steps.find((x) => x.id === id)!;
    for (const a of s.actions) {
      r.running.delete(a);
      if (a.qualifier === "S") continue;
      for (const stmt of nonRetentive(r.actions.get(a) ?? [])) this.write(stmt, false);
    }
  }

  private resetStored(rStmts: Stmt[]): void {
    const tagsR = targets(rStmts);
    for (const r of this.routines) {
      for (const [a] of [...r.stored]) {
        const mine = targets(r.actions.get(a) ?? []);
        if ([...mine].some((t) => tagsR.has(t))) {
          r.stored.delete(a);
          for (const s of nonRetentive(r.actions.get(a) ?? [])) this.write(s, false);
        }
      }
    }
  }

  /**
   * Runs a statement list. Returns "exit" when an EXIT leaves it (the loop around it stops),
   * "return" when a RETURN does (the routine or action stops), undefined when it ran to its end.
   */
  private exec(stmts: readonly Stmt[], r: Routine, stepId: GraphId | undefined): Flow {
    for (const s of stmts) {
      switch (s.k) {
        case "assign": {
          const env = this.env(r, undefined);
          if (s.chain) {
            // an element (Phase 6a-3, 6a-4) at the indexes' values now; outside an array the controller faults
            const path = chainPath(s.chain, env);
            if (!this.writable(path)) {
              this.note(`index:${s.target}`, `${path} is outside its array: the controller would stop with a major fault; the write is skipped`);
              break;
            }
            this.write(path, evaluate(s.value, env));
          } else this.write(s.target, evaluate(s.value, env));
          break;
        }
        case "if": {
          const env = this.env(r, undefined);
          const b = s.branches.find((x) => truthy(evaluate(x.cond, env)));
          const f = this.exec(b ? b.body : s.otherwise, r, stepId);
          if (f) return f;
          break;
        }
        case "case": {
          // the first branch whose labels hold the selector's (whole) value, else ELSE
          const raw = evaluate(s.selector, this.env(r, undefined));
          const v = Math.trunc(typeof raw === "boolean" ? (raw ? 1 : 0) : Number(raw));
          const b = s.branches.find((x) => x.labels.some((l) => v >= l.lo && v <= l.hi));
          const f = this.exec(b ? b.body : s.otherwise, r, stepId);
          if (f) return f;
          break;
        }
        case "for":
        case "while":
        case "repeat":
          if (this.loop(s, r, stepId) === "return") return "return";
          break;
        case "exit":
          return "exit";
        case "return":
          return "return";
        case "call":
          this.callRoutine(s.routine);
          break;
        case "invoke": {
          // `GEMMA(Gma);` in ST: EnableIn is true
          if (this.invoke(s.name, s.args, true, this.env(r, undefined)) === undefined && s.text.trim()) {
            this.note(s.text, `line ${s.line}: \`${s.text.trim()}\` is not simulated yet (skipped)`);
          }
          break;
        }
        case "skip":
          if (s.text.trim()) this.note(s.text, `line ${s.line}: \`${s.text.trim()}\` is not simulated yet (skipped)`);
          break;
      }
    }
    return undefined;
  }

  /**
   * FOR, WHILE, REPEAT (Phase 6c), all within the scan, as the controller does. FOR evaluates its
   * end and step once, then adds the step to the counter after each pass (the body may change
   * it). A loop that runs LOOP_LIMIT times in one go is cut with a note: the controller's
   * watchdog would stop it with a major fault.
   */
  private loop(s: Extract<Stmt, { k: "for" | "while" | "repeat" }>, r: Routine, stepId: GraphId | undefined): Flow {
    const env = this.env(r, undefined);
    const num = (v: Value): number => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : 0);
    let counter: (() => string) | undefined;
    let last = 0;
    let by = 1;
    if (s.k === "for") {
      counter = () => (s.chain ? chainPath(s.chain, env) : s.target);
      last = num(evaluate(s.end, env));
      by = s.by ? num(evaluate(s.by, env)) : 1;
      this.write(counter(), evaluate(s.start, env));
    }
    for (let n = 0; ; n++) {
      if (n === LOOP_LIMIT) {
        this.note(`loop:${s.line}`, `line ${s.line}: the ${s.k.toUpperCase()} loop ran ${LOOP_LIMIT} times in one scan: the controller's watchdog would stop it with a major fault; the loop is cut`);
        return undefined;
      }
      if (s.k === "for") {
        const v = num(env.get(counter!()));
        if (by >= 0 ? v > last : v < last) return undefined;
      } else if (s.k === "while" && !truthy(evaluate(s.cond, env))) return undefined;
      const f = this.exec(s.body, r, stepId);
      if (f === "return") return "return";
      if (f === "exit") return undefined;
      if (s.k === "for") this.write(counter!(), num(env.get(counter!())) + by);
      else if (s.k === "repeat" && truthy(evaluate(s.until, env))) return undefined;
    }
  }

  /** A ladder routine: its rungs, top to bottom (src/sim/ladder.ts). */
  private ladder(r: Routine): void {
    const env = this.env(r, undefined);
    // a box's operand with variable indexes (`levels[i]`, `l1.pumps[i].speed`, Phase 6a-3, 6a-4):
    // the element at their values now; outside an array the controller faults
    const at = (path: string): string | undefined => {
      if (!/\[\s*[^\]\d\s]/.test(path)) return path.toLowerCase();
      const p = indexed(path, env);
      if (!this.writable(p)) {
        this.note(`index:${p.replace(/\[.*$/, "")}`, `${p} is outside its array: the controller would stop with a major fault; the write is skipped`);
        return undefined;
      }
      return p;
    };
    const host: LadderHost = {
      env,
      write: (path, value) => {
        const p = at(path);
        if (p !== undefined) this.write(p, value);
      },
      struct: (name) => {
        const p = at(name.toLowerCase());
        return p === undefined ? undefined : this.structs.get(this.resolve(p));
      },
      call: (name) => this.callRoutine(name),
      invoke: (name, args, pin) => this.invoke(name, args, pin, env),
      note: (key, text) => this.note(key, text),
      scanMs: this.scanMs,
    };
    r.rungs!.forEach((t, i) => {
      const states = new Map<LNode, PartState>();
      if (t) runRung(t, host, states);
      r.states![i] = states;
    });
  }

  /** A structure's alias members (`Enabled : BOOL alias Status.0`), for every element: `p.enabled` → `p.status.0`. */
  private structAliases(prefix: string, shape: Shape, types: TypeTable, seen: ReadonlySet<string> = new Set()): void {
    if (shape.dims !== undefined) {
      const el: Shape = shape.udt !== undefined ? { type: shape.type, udt: shape.udt } : { type: shape.type };
      for (let i = 0; i < shape.dims; i++) this.structAliases(`${prefix}[${i}]`, el, types, seen);
      return;
    }
    const t = shape.type === "STRUCT" && shape.udt !== undefined ? types.get(shape.udt.toLowerCase()) : undefined;
    if (!t || seen.has(shape.udt!.toLowerCase())) return;
    const inner = new Set(seen).add(shape.udt!.toLowerCase());
    for (const m of t.members) {
      const path = `${prefix}.${m.name.text}`;
      if (m.alias !== undefined) this.aliasPaths.set(path.toLowerCase(), `${prefix}.${m.alias}`.toLowerCase());
      else if (m.type === "STRUCT" || m.dims !== undefined) {
        const s = shapeOf(m);
        if (s) this.structAliases(path, s, types, inner);
      }
    }
  }

  /** A routine called by `call`, JSR or a JSR box: inside an Add-On Instruction, one of its own. */
  private callRoutine(name: string): void {
    const target = this.scope ? this.scope.routines.get(name.toLowerCase()) : this.byName.get(name.toLowerCase());
    if (target) this.run(target);
    else this.note(`call ${name}`, `${name} is not in this file: the call is skipped`);
  }

  /**
   * An instance (Phase 6b): EnableIn, EnableOut and the Input / Output parameters are tags the
   * user sees (`Gma.Cde_Start`); the local tags are held hidden (`Gma.Gemma_FS`). EnableIn starts
   * at 1, the others at their defaults unless the tag's value lines give them.
   */
  private addInstance(
    prefix: string,
    aoi: AoiDecl,
    given: ReadonlyMap<string, number | string>,
    hidden: boolean,
    types: TypeTable,
    description: string | undefined,
    written: ReadonlySet<string>,
  ): void {
    const put = (name: string, type: TagType, v: number | string | undefined, input: boolean, hide: boolean): void => {
      if (type === "TIMER" || type === "COUNTER") {
        this.structs.set(name.toLowerCase(), newStruct(type, typeof v === "number" ? v : 0));
        input = false;
      }
      const value: Value = type === "BOOL" ? !!v : type === "STRING" ? (typeof v === "string" ? v : "") : typeof v === "number" ? v : 0;
      const tag: SimTag = { name, type, input, value };
      if (description && !hide) tag.description = description;
      if (hide) tag.hidden = true;
      this.tags.set(name.toLowerCase(), tag);
    };
    const value = (k: string, d: number | string | undefined): number | string | undefined => given.get(k.toLowerCase()) ?? d;
    put(`${prefix}.EnableIn`, "BOOL", value("enablein", 1), false, hidden);
    put(`${prefix}.EnableOut`, "BOOL", value("enableout", 0), false, hidden);
    for (const p of aoi.params) {
      if (p.alias !== undefined) {
        this.aliasPaths.set(`${prefix}.${p.name.text}`.toLowerCase(), `${prefix}.${p.alias}`.toLowerCase());
        continue;
      }
      if (p.usage === "inout") continue;
      const local = p.usage === "local";
      const sub = p.type === "STRUCT" && p.udt !== undefined ? this.aois.get(p.udt.toLowerCase()) : undefined;
      if (sub) {
        this.addInstance(`${prefix}.${p.name.text}`, sub.decl, new Map(), true, types, undefined, written);
        continue;
      }
      const shape = shapeOf(p);
      if (!shape) continue;
      for (const leaf of leaves(types, shape)) {
        const name = `${prefix}.${p.name.text}${leaf.path === "" || leaf.path.startsWith("[") ? leaf.path : `.${leaf.path}`}`;
        const d = leaf.path === "" ? (p.initialText ?? p.initial) : undefined;
        const input = p.usage === "in" && !hidden && !written.has(name.toLowerCase());
        put(name, leaf.type, local ? d : value(name.slice(prefix.length + 1), d), input, hidden || local);
      }
    }
  }

  /**
   * An Add-On Instruction's call (Phase 6b), `[GEMMA Gma]` or `GEMMA(Gma);`: EnableIn takes the
   * power (true in ST); when it is true, EnableOut is set and the Logic routine runs on the
   * instance; when false, EnableOut is cleared and the logic doesn't run (as Logix, without an
   * EnableInFalse routine). Gives EnableOut, or undefined when `name` isn't an instruction.
   */
  private invoke(name: string, args: readonly string[], pin: boolean, env: Env): boolean | undefined {
    if (FBD_INSTRUCTIONS[name.toUpperCase()]) return this.fbdCall(name.toUpperCase(), args, env);
    const a = this.aois.get(name.toLowerCase());
    if (!a) return undefined;
    const path = (text: string): string => this.resolve(indexed(text, env));
    const inst = args[0] !== undefined ? path(args[0]) : "";
    if (!this.tags.has(`${inst}.enablein`)) {
      this.note(`aoi ${name}:${inst}`, `\`${name}\`: \`${args[0] ?? ""}\` isn't an instance of it; the call is skipped`);
      return false;
    }
    const names = new Map<string, string>([["enablein", `${inst}.enablein`], ["enableout", `${inst}.enableout`]]);
    // after the instance, each required parameter in order: an InOut is bound to its argument,
    // a required input takes the argument's value now, a required output is copied to it after
    const outs: Array<[string, string]> = [];
    let k = 1;
    for (const p of a.decl.params) {
      const n = p.name.text.toLowerCase();
      const arg = p.usage !== "local" && p.required ? args[k++] : undefined;
      if (p.usage === "inout") names.set(n, arg !== undefined && p.type !== "MODULE" ? path(arg) : `${inst}.${n}`);
      else if (p.alias === undefined) names.set(n, `${inst}.${n}`);
      if (arg === undefined || p.usage === "inout") continue;
      const target = p.alias !== undefined ? `${inst}.${p.alias.toLowerCase()}` : `${inst}.${n}`;
      if (p.usage === "in") this.writeAt(target, evaluate(parseExpr(arg), env));
      else outs.push([target, path(arg)]);
    }
    // an alias stands for its target, wherever that is (a local tag, an InOut argument)
    for (const p of a.decl.params) {
      if (p.alias === undefined) continue;
      const alias = p.alias.toLowerCase();
      const base = /^\w+/.exec(alias)![0];
      names.set(p.name.text.toLowerCase(), (names.get(base) ?? `${inst}.${base}`) + alias.slice(base.length));
    }
    this.writeAt(`${inst}.enablein`, pin);
    this.writeAt(`${inst}.enableout`, pin);
    if (!pin) return false;
    const logic = a.routines.get("logic");
    const outer = this.scope;
    this.scope = { names, routines: a.routines };
    try {
      if (logic) this.run(logic);
    } finally {
      this.scope = outer;
    }
    if (outs.length) {
      // read and written as held (paths already resolved), outside any instruction's names
      const saved = this.scope;
      this.scope = undefined;
      const get = this.env(this.routines[0]!, undefined);
      for (const [from, to] of outs) this.writeAt(to, get.get(from));
      this.scope = saved;
    }
    return truthy(this.tags.get(`${inst}.enableout`)?.value ?? false);
  }

  /**
   * Logix's ST timers, counter and one-shots (6c): `TONR(t);` runs on the FBD_TIMER t, with
   * the inputs set before (`t.TimerEnable := go;`) and the outputs read after (`t.DN`). As
   * Studio's help describes them: TONR / TOFR / RTOR as the ladder's TON / TOF / RTO, with Reset;
   * CTUD counts CUEnable's and CDEnable's rising edges; OSRI / OSFI set OutputBit for one scan on
   * InputBit's rising / falling edge. The first scan needs a fresh edge (the help's "first scan").
   */
  private fbdCall(name: string, args: readonly string[], env: Env): boolean {
    const want = FBD_INSTRUCTIONS[name]!;
    const inst = args[0] !== undefined ? this.resolve(indexed(args[0], env)) : "";
    const probe = { FBD_TIMER: "timerenable", FBD_COUNTER: "cuenable", FBD_ONESHOT: "inputbit" }[want]!;
    if (!this.tags.has(`${inst}.${probe}`)) {
      this.note(`fbd ${name}:${inst}`, `\`${name}\`: \`${args[0] ?? ""}\` isn't an ${want}; the call is skipped`);
      return false;
    }
    const get = (m: string): Value => this.tags.get(`${inst}.${m}`)!.value;
    const on = (m: string): boolean => truthy(get(m));
    const n = (m: string): number => Math.trunc(Number(get(m)));
    const set = (m: string, v: Value): void => void (this.tags.get(`${inst}.${m}`)!.value = v);
    set("enablein", true);
    set("enableout", true);
    const prev = this.fbdHistory.get(inst);
    if (want === "FBD_ONESHOT") {
      const input = on("inputbit");
      // the first scan wants a fresh edge: a rising one from FALSE, a falling one from TRUE
      const was = prev ?? (name === "OSRI");
      set("outputbit", name === "OSRI" ? input && !was : !input && was);
      this.fbdHistory.set(inst, input);
      return true;
    }
    if (want === "FBD_COUNTER") {
      const up = on("cuenable");
      const down = on("cdenable");
      const hist = this.fbdCounts.get(inst) ?? { up: true, down: true };
      if (on("reset")) {
        for (const m of ["cu", "cd", "dn", "ov", "un"]) set(m, false);
        set("acc", 0);
        this.fbdCounts.set(inst, { up: true, down: true });
        return true;
      }
      let acc = n("acc");
      if (up && !hist.up) {
        if (acc === 2147483647) (acc = -2147483648), set("ov", true);
        else acc++;
      }
      if (down && !hist.down) {
        if (acc === -2147483648) (acc = 2147483647), set("un", true);
        else acc--;
      }
      set("acc", acc);
      set("cu", up);
      set("cd", down);
      set("dn", acc >= n("pre"));
      this.fbdCounts.set(inst, { up, down });
      return true;
    }
    // a timer: PRE below 0 is invalid (Status bits 0 and 1), the timer doesn't run
    if (n("pre") < 0) {
      set("status", n("status") | 3);
      return true;
    }
    set("status", n("status") & ~3);
    if (on("reset")) {
      for (const m of ["en", "tt", "dn"]) set(m, false);
      set("acc", 0);
      return true;
    }
    const s: Struct = { ...newStruct("TIMER", n("pre")), acc: n("acc"), en: on("en"), tt: on("tt"), dn: on("dn") };
    timer(s, name === "TONR" ? "TON" : name === "TOFR" ? "TOF" : "RTO", on("timerenable"), this.scanMs);
    set("acc", s.acc);
    set("en", s.en);
    set("tt", s.tt);
    set("dn", s.dn);
    return true;
  }

  /** Inside an Add-On Instruction: a name of the instruction as the path it stands for. */
  private resolve(path: string): string {
    if (this.scope) {
      const m = /^[a-z_]\w*/.exec(path);
      const to = m ? this.scope.names.get(m[0]) : undefined;
      if (to !== undefined) path = to + path.slice(m![0].length);
    }
    // an instance's alias parameter, read or written from outside (`s1.Inp_Fault`)
    if (this.aliasPaths.size && !this.tags.has(path)) {
      for (const [from, to] of this.aliasPaths) {
        if (path === from || path.startsWith(`${from}.`) || path.startsWith(`${from}[`)) return to + path.slice(from.length);
      }
    }
    return path;
  }

  /** `w.3`: bit 3 of an integer tag (Logix bit access), as its tag and its bit number. */
  private bitOf(path: string): { tag: SimTag; bit: number } | undefined {
    const m = /^(.*)\.(\d+)$/.exec(path);
    const tag = m ? this.tags.get(m[1]!) : undefined;
    if (!tag || !isInteger(tag.type) || Number(m![2]) >= INTEGER[tag.type].bits) return undefined;
    return { tag, bit: Number(m![2]) };
  }

  /** A path the simulation holds: a tag, an element, a structure's leaf, or a timer's / counter's member. */
  private writable(path: string): boolean {
    path = this.resolve(path);
    if (this.tags.has(path) || this.structs.has(path) || this.bitOf(path)) return true;
    const dot = path.lastIndexOf(".");
    return dot > 0 && this.structs.has(path.slice(0, dot));
  }

  private write(target: string, value: Value): void {
    this.writeAt(this.resolve(target), value);
  }

  /** A write to a path as the simulation holds it (no instruction's names). */
  private writeAt(target: string, value: Value): void {
    const b = this.tags.has(target) ? undefined : this.bitOf(target);
    if (b) {
      const v = BigInt(Math.trunc(Number(b.tag.value)));
      const mask = 1n << BigInt(b.bit);
      const n = truthy(value) ? v | mask : v & ~mask;
      const r = INTEGER[b.tag.type as IntegerType];
      b.tag.value = Number(r.min < 0n ? BigInt.asIntN(r.bits, n) : BigInt.asUintN(r.bits, n));
      return;
    }
    const tag = this.tags.get(target);
    if (tag) {
      const c = coerce(tag.type, value);
      tag.value = c.value;
      if (c.overflow) this.overflowNote(tag.name, tag.type, value);
      return;
    }
    const dot = target.lastIndexOf(".");
    const s = dot > 0 ? this.structs.get(target.slice(0, dot)) : undefined;
    if (s) {
      const m = target.slice(dot + 1);
      if (m === "pre" || m === "acc") s[m] = Math.trunc(Number(value));
      else if (m in s) (s as unknown as Record<string, Value>)[m] = truthy(value);
      return;
    }
    if (dot > 0) {
      const step = this.stepByName.get(target.slice(0, dot));
      const member = target.slice(dot + 1);
      if (step && member === "count") {
        step.r.steps.get(step.id)!.count = Math.trunc(Number(value));
        return;
      }
    }
    this.note(`write ${target}`, `\`${target}\` can't be written in the simulation (skipped)`);
  }

  private env(r: Routine, transitionId: GraphId | undefined): Env {
    const afterStep = transitionId ? r.graph?.transitions.find((t) => t.id === transitionId)?.afterStep : undefined;
    return {
      get: (path) => {
        path = this.resolve(path);
        const tag = this.tags.get(path);
        if (tag) return tag.value;
        const b = this.bitOf(path);
        if (b) return ((BigInt(Math.trunc(Number(b.tag.value))) >> BigInt(b.bit)) & 1n) === 1n;
        const dot = path.lastIndexOf(".");
        const s = dot > 0 ? this.structs.get(path.slice(0, dot)) : undefined;
        if (s) return structMember(s, path.slice(dot + 1)) ?? 0;
        // a STRING's members (Phase 6a-2): LEN, its length; DATA, its text
        const text = dot > 0 ? this.tags.get(path.slice(0, dot)) : undefined;
        if (text && typeof text.value === "string") {
          const m = path.slice(dot + 1);
          if (m === "len") return [...text.value].length;
          if (m === "data") return text.value;
        }
        if (dot > 0) {
          const step = this.stepByName.get(path.slice(0, dot));
          if (step) {
            const st = step.r.steps.get(step.id)!;
            switch (path.slice(dot + 1)) {
              case "x":
                return st.active;
              case "fs":
                return st.active && st.fs;
              case "t":
                return st.t;
              case "dn":
                return st.active && st.t >= step.presetMs;
              case "pre":
                return step.presetMs;
              case "count":
                return st.count;
              default:
                return 0;
            }
          }
        }
        return false;
      },
      isInt: (path) => {
        path = this.resolve(path);
        const tag = this.tags.get(path);
        if (tag) return !isFloat(tag.type);
        // members of timers, counters and steps: ACC, PRE, T, count… and bits
        return path.includes(".");
      },
      divideByZero: (op, divisor) =>
        this.note(
          `div0:${op}:${divisor.toLowerCase()}`,
          `${op === "/" ? "a division" : "a MOD"} by zero${divisor ? ` (${divisor} = 0)` : ""}: the controller raises a minor fault (type 4, code 4) and keeps running; the result is ${op === "/" ? "the dividend (integers) or infinity (REAL)" : "0"}`,
        ),
      after: (ms) => {
        const s = afterStep ? this.stepByName.get(afterStep.toLowerCase()) : undefined;
        const st = s?.r.steps.get(s.id);
        return !!st?.active && st.t >= ms;
      },
    };
  }

  /** An integer wrapped (Logix sets its overflow flag, a minor fault): noted once per tag. */
  private overflowNote(name: string, type: TagType, value: Value): void {
    const r = isInteger(type) ? INTEGER[type] : undefined;
    const range = r ? ` (${r.min} to ${r.max})` : "";
    this.note(`overflow:${name.toLowerCase()}`, `${name}: ${fmt(value)} doesn't fit a ${type}${range}; it wrapped, as in the controller (which sets its overflow flag, a minor fault)`);
  }

  private note(key: string, text: string): void {
    if (this.noted.has(key)) return;
    this.noted.add(key);
    this.log("note", text);
  }

  private log(kind: TraceEvent["kind"], text: string): void {
    this.trace.push({ scan: this.scans, time: this.time, kind, text });
    if (this.trace.length > MAX_TRACE) this.trace.splice(0, this.trace.length - MAX_TRACE);
  }
}

/** A value stored in a tag of `type`; an integer that doesn't fit wraps (`overflow`), as in the controller. */
function newRoutine(name: string, kind: Routine["kind"]): Routine {
  return { name, kind, started: false, steps: new Map(), actions: new Map(), conds: new Map(), preds: new Map(), succs: new Map(), stored: new Map(), running: new Set() };
}

/** A path with its variable indexes at their values now (`levels[i]` → `levels[2]`), lower case. */
function indexed(path: string, env: Env): string {
  if (!/\[\s*[^\]\d\s]/.test(path)) return path.toLowerCase();
  return path.replace(/\[([^\]]+)\]/g, (_, x: string) => `[${Math.trunc(Number(evaluate(parseExpr(x), env)))}]`).toLowerCase();
}

function coerce(type: TagType, v: Value): { value: Value; overflow: boolean } {
  if (type === "BOOL") return { value: truthy(v), overflow: false };
  // a STRING holds 82 characters (the tag analysis keeps numbers out of it)
  if (type === "STRING") return { value: typeof v === "string" ? [...v].slice(0, STRING_MAX).join("") : "", overflow: false };
  const n = typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "string" ? 0 : v;
  return isInteger(type) ? wrapInteger(type, n) : { value: n, overflow: false };
}

function fmt(v: Value): string {
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "string") return `'${v}'`;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

/** A transition as the trace names it: its condition, or `else` for the else leg. */
function shown(t: GTransition): string {
  return t.else ? "else" : t.condition;
}

/** Targets of the `[:=]` assignments (reset when the step ends). */
function nonRetentive(stmts: readonly Stmt[], out: string[] = []): string[] {
  for (const s of stmts) {
    if (s.k === "assign" && !s.retentive) out.push(s.target);
    for (const b of bodies(s)) nonRetentive(b, out);
  }
  return out;
}

/** How a statement list ended early (Simulator.exec). */
type Flow = "exit" | "return" | undefined;

/** Passes of one loop in one go before the simulation cuts it (the controller's watchdog would fault). */
const LOOP_LIMIT = 100_000;

// ---- graph: the steps before / after a transition (link patterns: src/model/graph.ts) -------

function preds(g: Graph, tid: GraphId): GraphId[] {
  const isStep = (id: GraphId) => g.steps.some((s) => s.id === id);
  const out: GraphId[] = [];
  for (const l of g.links) {
    if (l.to !== tid) continue;
    if (isStep(l.from)) out.push(l.from);
    else {
      const bid = l.from.includes(".") ? l.from.slice(0, l.from.indexOf(".")) : l.from;
      const b = g.branches.find((x) => x.id === bid);
      if (!b) continue;
      if (b.type === "selection" && b.flow === "diverge") {
        for (const l2 of g.links) if (l2.to === b.id && isStep(l2.from)) out.push(l2.from);
      } else if (b.type === "simultaneous" && b.flow === "converge") {
        for (const leg of b.legs) for (const l2 of g.links) if (l2.to === leg.id && isStep(l2.from)) out.push(l2.from);
      }
    }
  }
  return out;
}

function succs(g: Graph, tid: GraphId): GraphId[] {
  const isStep = (id: GraphId) => g.steps.some((s) => s.id === id);
  const out: GraphId[] = [];
  for (const l of g.links) {
    if (l.from !== tid) continue;
    if (isStep(l.to)) out.push(l.to);
    else {
      const bid = l.to.includes(".") ? l.to.slice(0, l.to.indexOf(".")) : l.to;
      const b = g.branches.find((x) => x.id === bid);
      if (!b) continue;
      if (b.type === "simultaneous" && b.flow === "diverge") {
        for (const leg of b.legs) for (const l2 of g.links) if (l2.from === leg.id && isStep(l2.to)) out.push(l2.to);
      } else if (b.type === "selection" && b.flow === "converge") {
        for (const l2 of g.links) if (l2.from === b.id && isStep(l2.to)) out.push(l2.to);
      }
    }
  }
  return out;
}
