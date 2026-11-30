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
import type { Chart, OperandKind, ProgramNode } from "../model/ast.js";
import { type Diagnostic, sortDiagnostics } from "../model/diagnostics.js";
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
export function analyzeTags(input: Chart | ProgramNode): TagAnalysis {
  const program: ProgramNode =
    "routines" in input ? input : { routines: [{ kind: "sfc", chart: input }], tagDecls: input.tagDecls };
  const ctx = new TagContext(program);
  collectDeclarations(ctx);
  readRoutines(ctx);
  checkReferences(ctx);
  const sorted = sortedRecords(ctx);
  const typeOf = decideTypes(ctx, sorted);
  const tags = reportTags(ctx, sorted, typeOf);
  return { tags, diagnostics: sortDiagnostics(ctx.diags), calls: ctx.calls, outside: ctx.outside };
}
