/**
 * Ladder in the simulation (Phase 5c): a rung is run left to right with the power coming from
 * the left rail; a branch passes power when one of its rows does. Coils, latches, timers,
 * counters, one-shots, math and calls act on the power reaching them, like the PLC (Logix
 * defaults, one scan = scanMs). Pure: the Simulator (src/sim/index.ts) gives the tag access.
 */
import { parseNeutral } from "../ladder/format.js";
import { COMPARE_SYMBOL, parts, type LNode, type RungNode } from "../ladder/model.js";
import { evaluate, parseExpr, truthy, type Env, type Expr, type Value } from "../st/expr.js";

/** A timer's or counter's members (lower case): pre, acc, en, tt, dn, cu, cd, ov, un. */
export interface Struct {
  type: "TIMER" | "COUNTER";
  pre: number;
  acc: number;
  en: boolean;
  tt: boolean;
  dn: boolean;
  cu: boolean;
  cd: boolean;
  ov: boolean;
  un: boolean;
}

export function newStruct(type: "TIMER" | "COUNTER", pre: number): Struct {
  return { type, pre, acc: 0, en: false, tt: false, dn: false, cu: false, cd: false, ov: false, un: false };
}

/** What the drawing shows of one part: closed (a contact's condition) and powered. */
export interface PartState {
  closed?: boolean;
  power: boolean;
  /** Power arriving at the part (from its left): the editor's power line (F2). */
  pin?: boolean;
}

export interface LadderHost {
  env: Env;
  write(path: string, value: Value): void;
  struct(name: string): Struct | undefined;
  call(routine: string): void;
  /** A box that is an Add-On Instruction (Phase 6b): runs it, gives its EnableOut; else undefined. */
  invoke?(name: string, args: string[], pin: boolean): boolean | undefined;
  note(key: string, text: string): void;
  scanMs: number;
}

/** The rung as a tree: written in bars, or Studio's text read back. */
export function rungTree(r: RungNode): LNode | undefined {
  return r.body ?? (r.neutral ? parseNeutral(r.neutral.text) : undefined);
}

/** Tags a ladder routine writes (they are not inputs). Lower case. */
export function ladderTargets(trees: readonly (LNode | undefined)[], out = new Set<string>()): Set<string> {
  for (const t of trees) {
    if (!t) continue;
    for (const p of parts(t)) {
      if (p.k === "coil") out.add(p.tag.text.toLowerCase());
      else if (p.k === "rising") out.add(p.storage.toLowerCase());
      else if (p.k === "box") {
        if (p.assign) out.add(p.assign.target.text.toLowerCase());
        else if (p.name === "ONS" && p.args[0]) out.add(p.args[0].text.toLowerCase());
        else if ((p.name === "OSR" || p.name === "OSF") && p.args[1]) {
          out.add(p.args[0]!.text.toLowerCase());
          out.add(p.args[1].text.toLowerCase());
        } else if (p.name === "MOV" && p.args[1]) out.add(p.args[1].text.toLowerCase());
      }
    }
  }
  return out;
}

const exprCache = new Map<string, Expr>();
const expr = (text: string): Expr => {
  let e = exprCache.get(text);
  if (!e) exprCache.set(text, (e = parseExpr(text)));
  return e;
};

/** Runs one rung; fills `states` (by part) for the drawing. */
export function runRung(tree: LNode, host: LadderHost, states: Map<LNode, PartState>): boolean {
  const value = (text: string): Value => evaluate(expr(text), host.env);
  const bool = (text: string): boolean => truthy(value(text));
  const go = (n: LNode, pin: boolean): boolean => {
    switch (n.k) {
      case "ser": {
        let p = pin;
        for (const it of n.items) p = go(it, p);
        states.set(n, { power: p, pin });
        return p;
      }
      case "par": {
        let out = false;
        for (const r of n.rows) out = go(r, pin) || out;
        states.set(n, { power: out, pin });
        return out;
      }
      case "no":
      case "nc": {
        const c = bool(n.tag.text) === (n.k === "no");
        states.set(n, { closed: c, power: pin && c, pin });
        return pin && c;
      }
      case "cmp": {
        const c = bool(`${n.a.text} ${COMPARE_SYMBOL[n.op]} ${n.b.text}`);
        states.set(n, { closed: c, power: pin && c, pin });
        return pin && c;
      }
      case "rising": {
        const c = bool(n.tag.text);
        const into = pin && c;
        const stored = bool(n.storage);
        host.write(n.storage.toLowerCase(), into);
        const out = into && !stored;
        states.set(n, { closed: c, power: out, pin });
        return out;
      }
      case "coil": {
        const k = n.tag.text.toLowerCase();
        if (n.q === "E") host.write(k, pin);
        else if (pin) host.write(k, n.q === "L");
        states.set(n, { power: pin, pin });
        return pin;
      }
      case "box": {
        const out = box(n, pin);
        states.set(n, { power: pin, pin, closed: out === pin ? undefined : out });
        return out;
      }
    }
  };

  const box = (b: Extract<LNode, { k: "box" }>, pin: boolean): boolean => {
    const a = b.args.map((x) => x.text);
    if (b.assign) {
      if (pin) host.write(b.assign.target.text.toLowerCase(), value(b.assign.expr.text));
      return pin;
    }
    switch (b.name) {
      case "TON":
      case "TOF":
      case "RTO": {
        const t = host.struct(a[0] ?? "");
        if (t) timer(t, b.name, pin, host.scanMs);
        return pin;
      }
      case "CTU":
      case "CTD": {
        const c = host.struct(a[0] ?? "");
        if (c) {
          // each instruction keeps its own edge memory (.CU for CTU, .CD for CTD), as in Logix:
          // a counter used by a CTU and a CTD counts each one's rising edges
          const up = b.name === "CTU";
          if (pin && !(up ? c.cu : c.cd)) c.acc += up ? 1 : -1;
          if (up) c.cu = pin;
          else c.cd = pin;
          c.dn = c.acc >= c.pre;
        }
        return pin;
      }
      case "RES": {
        const s = host.struct(a[0] ?? "");
        // Logix RES clears ACC and the status bits, the counters' edge bits too (.CU / .CD): a counter
        // reset while its rung is still true counts again on the next scan
        if (s && pin) Object.assign(s, { acc: 0, dn: false, tt: false, en: false, ov: false, un: false, cu: false, cd: false });
        return pin;
      }
      case "ONS": {
        const k = (a[0] ?? "").toLowerCase();
        const stored = bool(k);
        host.write(k, pin);
        return pin && !stored;
      }
      case "OSR":
      case "OSF": {
        const [st, outBit] = a;
        if (!st || !outBit) return pin;
        const stored = bool(st);
        host.write(st.toLowerCase(), pin);
        host.write(outBit.toLowerCase(), b.name === "OSR" ? pin && !stored : !pin && stored);
        return pin;
      }
      case "MOV":
        if (pin && a[1]) host.write(a[1].toLowerCase(), value(a[0]!));
        return pin;
      case "ADD":
      case "SUB":
      case "MUL":
      case "DIV":
        if (pin && a[2]) host.write(a[2].toLowerCase(), value(`(${a[0]}) ${{ ADD: "+", SUB: "-", MUL: "*", DIV: "/" }[b.name]} (${a[1]})`));
        return pin;
      case "CPT":
        if (pin && a[0]) host.write(a[0].toLowerCase(), value(a.slice(1).join(",")));
        return pin;
      case "JSR":
        if (pin && a[0]) host.call(a[0]);
        return pin;
      case "GEQ":
      case "GRT":
      case "LEQ":
      case "LES":
      case "EQU":
      case "NEQ":
        return pin && bool(`${a[0]} ${COMPARE_SYMBOL[b.name]} ${a[1]}`);
      case "NOP":
        return pin;
      default: {
        const out = host.invoke?.(b.name, a, pin);
        if (out !== undefined) return out;
        host.note(`box ${b.name}`, `\`${b.name}\` is not simulated yet (it passes the power on)`);
        return pin;
      }
    }
  };

  return go(tree, true);
}

/**
 * One scan of a timer (Logix: TON / TOF / RTO, ACC in ms). The scan the timer starts, it only
 * takes the time (ACC unchanged); it accumulates from the next scan, as in Logix and IEC.
 */
export function timer(t: Struct, kind: "TON" | "TOF" | "RTO", pin: boolean, dt: number): void {
  const was = t.en;
  t.en = pin;
  if (kind === "TON") {
    if (pin) t.acc = was ? Math.min(t.pre, t.acc + dt) : 0;
    else t.acc = 0;
    t.dn = pin && t.acc >= t.pre;
    t.tt = pin && !t.dn;
  } else if (kind === "RTO") {
    if (pin && was) t.acc = Math.min(t.pre, t.acc + dt);
    t.dn = t.acc >= t.pre;
    t.tt = pin && !t.dn;
  } else {
    if (pin) {
      t.acc = 0;
      t.dn = true;
      t.tt = false;
    } else if (t.dn) {
      if (!was) t.acc = Math.min(t.pre, t.acc + dt);
      if (t.acc >= t.pre) t.dn = false;
      t.tt = t.dn;
    }
  }
}

/** A member read: `t1.dn`, `c1.acc`… */
export function structMember(s: Struct, member: string): Value | undefined {
  switch (member) {
    case "pre":
    case "acc":
      return s[member];
    case "en":
    case "tt":
    case "dn":
    case "cu":
    case "cd":
    case "ov":
    case "un":
      return s[member];
    default:
      return undefined;
  }
}
