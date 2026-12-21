/**
 * Tag analysis (SPEC §7, §9.2 E400-E410, W302, W400-W404): scans every action and condition,
 * creates tags, infers their types and reports ST slips.
 *
 * Five stages over one shared state (src/tags/analysis/):
 *   1. collect.ts: `tag` lines, ladder TIMER / COUNTER boxes and presets, other routines' operand
 *      tags, the `io` block;
 *   2. units.ts (with expr.ts): every action, condition, ST routine and rung, read for evidence;
 *   3. checks.ts: alias paths and `sfc tags`, once every tag is known;
 *   4. types.ts: one type per group of tags;
 *   5. report.ts: the tag table and the per-tag checks.
 */
import { type AoiDecl, type Chart, type OperandKind, type ProgramNode, type TagDecl, key } from "../model/ast.js";
import { type Diagnostic, error, sortDiagnostics } from "../model/diagnostics.js";
import type { TagInfo } from "../model/graph.js";
import { collectDeclarations } from "./analysis/collect.js";
import { checkReferences } from "./analysis/checks.js";
import { TagContext } from "./analysis/context.js";
import { reportTags } from "./analysis/report.js";
import type { CallRef, OutsideRef } from "./analysis/shared.js";
import { decideTypes, sortedRecords } from "./analysis/types.js";
import { readRoutines } from "./analysis/units.js";

export type { CallRef, OutsideRef } from "./analysis/shared.js";

export interface TagAnalysis {
  tags: TagInfo[];
  diagnostics: Diagnostic[];
  /** Every routine call, in file order. Checked against the routines by src/validate. */
  calls: CallRef[];
  /** Operands of other routines named in the code, in file order. */
  outside: OutsideRef[];
}

/** The operand numbers `outside` reserves, per kind. */
export function reservedOperands(outside: readonly OutsideRef[]): Record<OperandKind, Set<number>> {
  const out: Record<OperandKind, Set<number>> = { step: new Set(), transition: new Set(), action: new Set() };
  for (const o of outside) out[o.kind].add(o.number);
  return out;
}

/**
 * Analyzes the tags of a chart or of a whole program (every SFC routine and ST routine;
 * one namespace, SPEC §3.4 and §4.5).
 */
export function analyzeTags(input: Chart | ProgramNode, nested = false): TagAnalysis {
  const program: ProgramNode =
    "routines" in input ? input : { routines: [{ kind: "sfc", chart: input }], tagDecls: input.tagDecls };
  const ctx = new TagContext(program);
  collectDeclarations(ctx);
  readRoutines(ctx);
  checkReferences(ctx);
  const sorted = sortedRecords(ctx);
  const typeOf = decideTypes(ctx, sorted);
  // each instruction's logic once, at the top (an instruction's own analysis knows the others only as
  // types); before the report: what the logic writes decides whether a call writes the tags it is given
  if (nested) ctx.markPassed();
  else {
    const written = new Map<string, ReadonlySet<string>>();
    for (const aoi of program.aois ?? []) {
      const r = aoiAnalysis(program, aoi);
      ctx.diags.push(...r.diagnostics);
      written.set(key(aoi.name.text), r.written);
    }
    ctx.markPassed(written);
  }
  const tags = reportTags(ctx, sorted, typeOf);
  return { tags, diagnostics: sortDiagnostics(ctx.diags), calls: ctx.calls, outside: ctx.outside };
}

/**
 * An Add-On Instruction's logic (Phase 6b) is read on its own: its names are its parameters,
 * its local tags, EnableIn and EnableOut, and nothing of the program's (E421). `written`: the names it writes.
 */
function aoiAnalysis(program: ProgramNode, aoi: AoiDecl): { diagnostics: Diagnostic[]; written: ReadonlySet<string> } {
  const sys = (n: string): TagDecl => ({ name: { text: n, span: aoi.name.span }, type: "BOOL", span: aoi.span });
  const tagDecls: TagDecl[] = [sys("EnableIn"), sys("EnableOut")];
  for (const p of aoi.params) {
    const d: TagDecl = { name: p.name, span: p.span };
    if (p.type !== undefined) d.type = p.type;
    if (p.udt !== undefined) d.udt = p.udt;
    if (p.dims !== undefined) d.dims = p.dims;
    tagDecls.push(d);
  }
  const inner: ProgramNode = { routines: aoi.routines, tagDecls, types: program.types ?? [], aois: (program.aois ?? []).filter((a) => a !== aoi) };
  const r = analyzeTags(inner, true);
  const known = new Set(tagDecls.map((d) => key(d.name.text)));
  for (const p of aoi.params) {
    const base = p.alias !== undefined ? /^\w+/.exec(p.alias)![0] : undefined;
    if (base !== undefined && (!known.has(key(base)) || ["enablein", "enableout"].includes(key(base)) || key(base) === key(p.name.text))) {
      r.diagnostics.push(error("E421", p.span, `\`${p.name.text}\` is an alias of \`${p.alias}\`: \`${base}\` isn't another parameter or local tag of \`${aoi.name.text}\``));
    }
  }
  // a box's preset (`[TON T 2s]`) is the default of a TIMER or COUNTER that has none
  for (const p of aoi.params) {
    const t = (p.type === "TIMER" || p.type === "COUNTER") && p.initial === undefined && p.dims === undefined ? r.tags.find((x) => key(x.name) === key(p.name.text)) : undefined;
    if (t?.initial !== undefined) p.initial = t.initial;
  }
  const out = r.diagnostics.filter((d) => d.code !== "W404");
  for (const t of r.tags) {
    if (known.has(key(t.name))) continue;
    for (const u of t.uses ?? []) {
      out.push(error("E421", u, `\`${t.name}\` isn't a parameter or a local tag of \`${aoi.name.text}\`: an Add-On Instruction sees only its own; add \`local ${t.name} : ${t.type ?? "BOOL"}\` (or \`in\`, \`out\`) to its block`,
        `local ${t.name} : ${t.type ?? "BOOL"}`));
    }
  }
  for (const c of r.calls) {
    if (c.via === "jsr" && !aoi.routines.some((x) => key(x.name.text) === key(c.name)))
      out.push(error("E421", c.span, `\`${c.name}\` isn't a routine of \`${aoi.name.text}\`: an Add-On Instruction calls only its own routines`));
  }
  // writing an alias parameter writes the parameter it stands for
  const written = new Set(r.tags.filter((t) => t.writes?.length).map((t) => key(t.name)));
  for (const p of aoi.params) if (p.alias !== undefined && written.has(key(p.name.text))) written.add(key(/^\w+/.exec(p.alias)![0]));
  return { diagnostics: out, written };
}
