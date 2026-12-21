/**
 * The state shared by the stages of the tag analysis: what each tag is (records, unified through
 * assignments), the file's namespaces, and what the stages report.
 */
import { type AoiDecl, type AoiParam, type IoEntry, type ProgramNode, type TagType, key, pinnedOperand, walk } from "../../model/ast.js";
import type { Diagnostic, Span } from "../../model/diagnostics.js";
import type { Tok } from "../lexer.js";
import { programTypes, typeTable, type Shape, type TypeTable } from "../../model/structs.js";
import { type CallRef, type Ev, type EvType, type OutsideRef, type Rec, type Ref, spanOf } from "./shared.js";

export class TagContext {
  readonly diags: Diagnostic[] = [];
  readonly calls: CallRef[] = [];
  readonly outside: OutsideRef[] = [];
  /** Every tag, by key. */
  readonly recs = new Map<string, Rec>();
  /** Union-find over tag keys: tags assigned to each other share a type. */
  private readonly parent = new Map<string, string>();

  // ---- namespaces
  readonly stepsByKey = new Map<string, { name: string; presetMs?: number }>();
  readonly transKeys = new Set<string>();
  /** Elements whose name pins an operand number (`s3`, `tr7`, SPEC §8.2), by number. */
  readonly pinnedBy: Record<"step" | "transition", Map<number, string>> = { step: new Map(), transition: new Map() };
  readonly routineKeys = new Set<string>();
  /** Routine the unit being analyzed belongs to. */
  currentRoutine = "";

  // ---- filled by collect.ts
  /** Types from `tag` lines. */
  readonly declType = new Map<string, TagType>();
  /** Declared arrays (Phase 6a-3): their number of elements. */
  readonly declDims = new Map<string, number>();
  /** Declared structure tags (Phase 6a-4), and arrays of structures: what they hold. */
  readonly structDecl = new Map<string, Shape>();
  /** The file's `type` blocks by name. */
  readonly types: TypeTable;
  /** The file's Add-On Instructions by name (Phase 6b): `GEMMA(Gma)` and `[GEMMA Gma]` call them. */
  readonly aois = new Map<string, AoiDecl>();
  /** Tags of TON / CTU boxes (SPEC §4.6). */
  readonly structured = new Map<string, { type: "TIMER" | "COUNTER"; span: Span }>();
  /** Presets of timer and counter boxes. */
  readonly presets = new Map<string, { value: number; span: Span }>();
  /** Keys of declared operand names: kept and exported even when the code names them only as elements. */
  readonly operandDecls = new Set<string>();
  readonly ioByKey = new Map<string, IoEntry>();
  /** `io` lines aliasing a tag member (`ejections  Step_017.Count`): checked once every tag is known. */
  readonly aliasPaths: IoEntry[] = [];

  constructor(readonly program: ProgramNode) {
    this.types = typeTable(programTypes(program));
    for (const a of program.aois ?? []) if (!this.aois.has(key(a.name.text))) this.aois.set(key(a.name.text), a);
    for (const r of program.routines) {
      const name = r.kind === "sfc" ? r.name?.text : r.name.text;
      if (name) this.routineKeys.add(key(name));
    }
    for (const r of program.routines) {
      if (r.kind !== "sfc") continue;
      for (const el of walk(r.chart.body)) {
        if (el.kind === "step") {
          if (!this.stepsByKey.has(key(el.name.text))) this.stepsByKey.set(key(el.name.text), { name: el.name.text, presetMs: el.presetMs });
          const n = pinnedOperand("step", el.name.text);
          if (n !== undefined && !this.pinnedBy.step.has(n)) this.pinnedBy.step.set(n, el.name.text);
        } else if (el.kind === "transition") {
          this.transKeys.add(key(el.name.text));
          const n = el.auto ? undefined : pinnedOperand("transition", el.name.text);
          if (n !== undefined && !this.pinnedBy.transition.has(n)) this.pinnedBy.transition.set(n, el.name.text);
        }
      }
    }
  }

  getRec(k: string): Rec {
    let r = this.recs.get(k);
    if (!r) {
      r = { key: k, uses: [], decls: [], ev: [] };
      this.recs.set(k, r);
      this.parent.set(k, k);
    }
    return r;
  }
  find(k: string): string {
    let r = k;
    while (this.parent.get(r) !== r) r = this.parent.get(r) ?? r;
    return r;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  }

  /** Uses that write their tag (6e), `key|line|col`: left of `:=`, a coil, a timer's instance, a box's destination. */
  readonly writes = new Set<string>();
  /** The use of `name` at `at` writes it (6e: the cross reference's W). */
  markWrite(name: string, at: { line: number; col: number }): void {
    this.writes.add(`${key(name)}|${at.line}|${at.col}`);
  }

  /** Tags given to an Add-On Instruction's `inout` and `out` parameters: written if its logic writes the parameter. */
  readonly passed: Array<{ aoi: string; param: AoiParam; tag: string; at: { line: number; col: number } }> = [];
  /** Uses that read their tag and write it (an `inout`), keyed as `writes`. */
  readonly readWrites = new Set<string>();
  /** Settles `passed`. `written`: each instruction's written parameters; without it (inside an instruction), every one counts as written. */
  markPassed(written?: ReadonlyMap<string, ReadonlySet<string>>): void {
    for (const p of this.passed) {
      if (p.param.usage === "inout" && written && !written.get(p.aoi)?.has(key(p.param.name.text))) continue;
      this.markWrite(p.tag, p.at);
      if (p.param.usage === "inout") this.readWrites.add(`${key(p.tag)}|${p.at.line}|${p.at.col}`);
    }
  }

  /** A tag named in the code: a use of it. */
  use(t: Tok): Ref {
    const k = key(t.t);
    this.getRec(k).uses.push({ name: t.t, span: spanOf(t) });
    return { key: k, name: t.t, span: spanOf(t) };
  }
  /** Evidence of a tag's type. */
  evid(r: Ref, type: EvType, weak = false, literal = false, logic = false): void {
    const ev: Ev = { type, weak, span: r.span, tag: r.name };
    if (literal) ev.literal = true;
    if (logic) ev.logic = true;
    this.getRec(r.key).ev.push(ev);
  }
}
