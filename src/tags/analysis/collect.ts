/**
 * Stage 1 of the tag analysis: what the file declares before any code is read: `tag` lines, the
 * TIMER / COUNTER tags of ladder boxes and their presets, tags of other routines' elements, and the
 * `io` block.
 */
import { type OperandKind, type TagType, IO_ADDRESS_RE, isBitAddress, TAG_PATH_RE, key, operandName } from "../../model/ast.js";
import { error } from "../../model/diagnostics.js";
import { COUNTER_BOXES, TIMER_BOXES, parts } from "../../ladder/model.js";
import type { TagContext } from "./context.js";
import { checkModules } from "../../model/modules.js";

export function collectDeclarations(ctx: TagContext): void {
  tagLines(ctx);
  messageTargets(ctx);
  ladderStructures(ctx);
  operandTags(ctx);
  ioBlock(ctx);
  ctx.diags.push(...checkModules(ctx.program));
}

/** `tag` lines: their types (E408 when one tag gets two). */
function tagLines(ctx: TagContext): void {
  const { diags, declType } = ctx;
  for (const d of ctx.program.tagDecls) {
    const k = key(d.name.text);
    const r = ctx.getRec(k);
    r.decls.push(d);
    if (d.dims !== undefined) ctx.declDims.set(k, d.dims);
    if (d.type === "STRUCT" && d.udt !== undefined) ctx.structDecl.set(k, d.dims !== undefined ? { type: "STRUCT", udt: d.udt, dims: d.dims } : { type: "STRUCT", udt: d.udt });
    if (d.type) {
      const prev = declType.get(k);
      if (!prev) declType.set(k, d.type);
      else if (prev !== d.type) {
        const first = r.decls.find((x) => x.type === prev);
        diags.push(
          error(
            "E408",
            d.name.span,
            `tag \`${d.name.text}\` declared twice with different types (${prev} at line ${first?.name.span.line ?? "?"}, ${d.type} here)`,
            "keep a single `tag` line with the right type",
          ),
        );
      }
    }
  }
}

/** Ladder (SPEC §4.6): a TON / CTU box makes its tag a TIMER / COUNTER; presets; RES targets. */
function ladderStructures(ctx: TagContext): void {
  const { diags, structured, presets, declType } = ctx;
  const ladderBoxes = ctx.program.routines.flatMap((r) =>
    r.kind === "ladder" ? r.rungs.flatMap((g) => (g.body ? [...parts(g.body)] : [])) : [],
  );
  for (const p of ladderBoxes) {
    if (p.k !== "box" || !p.args[0]) continue;
    const type = TIMER_BOXES.has(p.name) ? "TIMER" : COUNTER_BOXES.has(p.name) ? "COUNTER" : undefined;
    if (!type) continue;
    const a = p.args[0];
    const k = key(a.text);
    const prev = structured.get(k);
    if (prev && prev.type !== type) {
      diags.push(error("E404", a.span, `\`${a.text}\` is used as a ${type} here and as a ${prev.type} (line ${prev.span.line})`));
    } else if (!prev) structured.set(k, { type, span: a.span });
    if (p.preset === undefined) continue;
    const pv = presets.get(k);
    if (pv && pv.value !== p.preset) {
      diags.push(
        error("E809", p.args[1]!.span, `\`${a.text}\` has two presets (here and line ${pv.span.line})`,
          "a timer or counter has one preset, kept in its tag: write it in one box only"),
      );
    } else if (!pv) presets.set(k, { value: p.preset, span: p.args[1]!.span });
  }
  for (const p of ladderBoxes) {
    if (p.k !== "box" || p.name !== "RES" || !p.args[0]) continue;
    const k = key(p.args[0].text);
    const d = declType.get(k);
    if (!structured.has(k) && d !== "TIMER" && d !== "COUNTER") {
      diags.push(
        error("E811", p.args[0].span, `\`[RES ${p.args[0].text}]\` resets a timer or a counter: \`${p.args[0].text}\` is neither`,
          `use it in a box like \`[TON ${p.args[0].text} 2s]\`, or declare it: \`tag ${p.args[0].text} : TIMER\``),
      );
    }
  }
}

const OPERAND_TYPE: Record<OperandKind, TagType> = { step: "SFC_STEP", transition: "BOOL", action: "SFC_ACTION" };

/** Tags of elements of other routines (`tag Step_016 : SFC_STEP`, SPEC §7.3). */
function operandTags(ctx: TagContext): void {
  const { diags } = ctx;
  for (const d of ctx.program.tagDecls) {
    const op = operandName(d.name.text);
    if (!op) {
      if (d.type === "SFC_STEP" || d.type === "SFC_ACTION") {
        diags.push(error("E409", d.name.span, `${d.type} is only for the tag of an element of another routine (\`tag Step_016 : ${d.type}\`)`));
      }
      continue;
    }
    const mine = op.kind === "action" ? undefined : ctx.pinnedBy[op.kind].get(op.number);
    if (mine !== undefined) {
      diags.push(error("E405", d.name.span, `\`${d.name.text}\` is the ${op.kind} \`${mine}\` of this file: its tag is written by the export`));
    } else if (d.type !== OPERAND_TYPE[op.kind]) {
      diags.push(
        error("E405", d.name.span, `\`${d.name.text}\` is the tag of a ${op.kind} of another routine: declare it as \`tag ${d.name.text} : ${OPERAND_TYPE[op.kind]}\``),
      );
    } else {
      ctx.operandDecls.add(key(d.name.text));
      ctx.outside.push({ kind: op.kind, number: op.number, name: d.name.text, span: d.name.span });
    }
  }
}

/** The `io` block (SPEC §7.6): an I/O point makes its tag exist (an alias tag); a bit address is BOOL evidence. */
function ioBlock(ctx: TagContext): void {
  const { diags, ioByKey, declType } = ctx;
  for (const e of ctx.program.io ?? []) {
    const k = key(e.name.text);
    const prev = ioByKey.get(k);
    if (prev) {
      diags.push(
        error("E415", e.name.span, `\`${e.name.text}\` is already mapped to \`${prev.address.text}\` (line ${prev.span.line})`,
          "keep one `io` line per tag"),
      );
      continue;
    }
    ioByKey.set(k, e);
    const r = ctx.getRec(k);
    r.io = e;
    if (!IO_ADDRESS_RE.test(e.address.text) && TAG_PATH_RE.test(e.address.text)) ctx.aliasPaths.push(e);
    if (!isBitAddress(e.address.text)) continue;
    const declared = declType.get(k);
    if (declared && declared !== "BOOL") {
      const d = r.decls.find((x) => x.type === declared);
      diags.push(
        error("E414", e.address.span,
          `\`${e.name.text}\` is mapped to the bit \`${e.address.text}\` but declared as ${declared} (line ${d?.name.span.line ?? "?"})`,
          "a bit is a BOOL: remove the type from the `tag` line, or map a word address"),
      );
      continue;
    }
    r.ev.push({ type: "BOOL", weak: false, span: e.address.span, tag: e.name.text });
  }
}

/** A MESSAGE's setup naming a tag of the program (`DestinationTag = 'buf'`): a use of it. */
function messageTargets(ctx: TagContext): void {
  for (const d of ctx.program.tagDecls) {
    if (d.type !== "MESSAGE") continue;
    for (const v of d.values ?? []) {
      if (!["destinationtag", "localelement", "sourceelement"].includes(v.path.toLowerCase()) || typeof v.value !== "string") continue;
      const base = /^[A-Za-z_]\w*/.exec(v.value)?.[0];
      if (base && ctx.declType.has(base.toLowerCase())) ctx.getRec(base.toLowerCase()).uses.push({ name: base, span: v.span });
    }
  }
}
