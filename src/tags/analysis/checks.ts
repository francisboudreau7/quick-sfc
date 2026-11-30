/**
 * Stage 3 of the tag analysis, once every tag is known: `io` lines aliasing a tag member
 * (SPEC §7.6) and the `sfc tags` list (SPEC §7.7).
 */
import { key, operandName } from "../../model/ast.js";
import { type Span, error } from "../../model/diagnostics.js";
import type { TagContext } from "./context.js";

export function checkReferences(ctx: TagContext): void {
  const { diags, stepsByKey, transKeys, recs, program } = ctx;
  for (const e of ctx.aliasPaths) {
    const base = /^\w+/.exec(e.address.text)![0];
    const baseSpan: Span = { ...e.address.span, endCol: e.address.span.col + base.length };
    const op = operandName(base);
    if (op) {
      const mine = op.kind === "action" ? undefined : ctx.pinnedBy[op.kind].get(op.number);
      if (mine !== undefined) {
        diags.push(error("E405", baseSpan, `\`${base}\` is the ${op.kind} \`${mine}\` of this file: write \`${mine}\``));
      } else ctx.outside.push({ kind: op.kind, number: op.number, name: base, span: baseSpan });
    } else if (!stepsByKey.has(key(base)) && !transKeys.has(key(base)) && !(recs.get(key(base))?.decls.length || recs.get(key(base))?.io || recs.get(key(base))?.uses.length)) {
      diags.push(
        error("E413", baseSpan, `\`${e.address.text}\`: \`${base}\` is not a tag, a step or an I/O module`,
          "an I/O path has a module part with `:` (Local:1:I.Data.0); a tag member starts with a tag or a step"),
      );
    } else if (e.scope === "controller") {
      // a controller tag can't alias a program tag (Studio 5000)
      const isElement = stepsByKey.has(key(base)) || transKeys.has(key(base));
      const atController = isElement
        ? (program.controllerElements ?? []).some((n) => key(n.text) === key(base))
        : [...(recs.get(key(base))?.decls ?? []), ...(recs.get(key(base))?.io ? [recs.get(key(base))!.io!] : [])].some((d) => d.scope === "controller");
      if (!atController) {
        diags.push(
          error("E418", baseSpan, `\`${e.name.text}\` is a controller tag: it can't alias \`${base}\`, a program tag`,
            isElement ? `add \`${base}\` to \`sfc tags\`, or move \`${e.name.text}\` out of the \`controller\` block` : `move \`${base}\` into the \`controller\` block too`),
        );
      }
    }
  }
  for (const n of program.controllerElements ?? []) {
    if (!stepsByKey.has(key(n.text)) && !transKeys.has(key(n.text))) {
      diags.push(error("E419", n.span, `\`${n.text}\` is not a step or a named transition of this file`, "`sfc tags` lists steps and transitions whose tags are controller tags"));
    }
  }
}
