/**
 * Stage 5 of the tag analysis: the tag table, and the checks made per tag (reserved names, names
 * shared with steps / transitions / routines, Studio naming rules, other spellings, unused tags,
 * scope, values and presets), then W400 for a likely typo.
 */
import type { TagDecl, TagType } from "../../model/ast.js";
import { type Span, error, warning } from "../../model/diagnostics.js";
import type { TagInfo } from "../../model/graph.js";
import type { TagContext } from "./context.js";
import { MAX_TAG_NAME, RESERVED_RE, type Rec, type Use, cmpSpan, distance } from "./shared.js";
import { typedDecl } from "./types.js";

export function reportTags(ctx: TagContext, sortedRecs: readonly Rec[], typeOf: ReadonlyMap<string, TagType>): TagInfo[] {
  const { diags, program, stepsByKey, transKeys } = ctx;
  const flagged = new Set<string>();
  const infos: TagInfo[] = [];
  const occurrences = (r: Rec): { name: string; span: Span; decl: boolean }[] =>
    [
      ...r.decls.map((d) => ({ name: d.name.text, span: d.name.span, decl: true })),
      ...(r.io ? [{ name: r.io.name.text, span: r.io.name.span, decl: true }] : []),
      ...r.uses.map((u) => ({ name: u.name, span: u.span, decl: false })),
    ].sort((a, b) => cmpSpan(a.span, b.span));

  for (const r of sortedRecs) {
    r.uses.sort((a, b) => cmpSpan(a.span, b.span));
    const occ = occurrences(r);
    const firstDecl = r.decls[0];
    const canonical = firstDecl ? firstDecl.name.text : (r.io?.name.text ?? r.uses[0]?.name ?? r.key);
    const firstOcc = firstDecl ? { span: firstDecl.name.span } : r.io ? { span: r.io.name.span } : occ[0];

    if (firstOcc && RESERVED_RE.test(canonical) && !ctx.operandDecls.has(r.key) && !r.decls.length) {
      flagged.add(r.key);
      diags.push(error("E405", firstOcc.span, `\`${canonical}\` is a reserved name (${RESERVED_RE.test(canonical) ? "used for generated operands" : "qSFC keyword"})`));
    }
    if (firstOcc && ctx.routineKeys.has(r.key) && !stepsByKey.has(r.key) && !transKeys.has(r.key)) {
      flagged.add(r.key);
      diags.push(
        error("E410", firstOcc.span, `\`${canonical}\` is a routine, not a tag`,
          r.decls.length ? "names are shared by routines, steps, transitions and tags: rename one" : `run it with \`call ${canonical};\``),
      );
    } else if (firstOcc && (stepsByKey.has(r.key) || transKeys.has(r.key))) {
      flagged.add(r.key);
      const what = stepsByKey.has(r.key) ? "step" : "transition";
      diags.push(error("E410", firstOcc.span, `\`${canonical}\` is both a ${what} and a tag`, "names are shared by steps, transitions and tags: rename one"));
    }
    // Studio naming rules (SPEC §3.4) for tags that only appear in ST; declared names are
    // already checked by the parser. Only length and underscores can fail here: the ST
    // scanner guarantees the character set.
    if (!firstDecl && !r.io && firstOcc) {
      if (canonical.length > MAX_TAG_NAME) {
        flagged.add(r.key);
        diags.push(error("E102", firstOcc.span, `name \`${canonical}\` is ${canonical.length} characters long; the maximum is ${MAX_TAG_NAME}`));
      }
      if (canonical.includes("__") || canonical.endsWith("_")) {
        flagged.add(r.key);
        diags.push(error("E103", firstOcc.span, `name \`${canonical}\` can't contain \`__\` or end with \`_\` (Studio 5000 rule)`));
      }
    }
    // W401: other spellings
    const seen = new Set<string>([canonical]);
    for (const o of occ) {
      if (seen.has(o.name)) continue;
      seen.add(o.name);
      diags.push(warning("W401", o.span, `\`${canonical}\` and \`${o.name}\` are the same tag; the first spelling is used`, `write it as \`${canonical}\``));
    }
    // a `tag` line with a value makes the tag exist even when unused (SPEC §7.4: a timer set up
    // for later, or a Studio tag brought back by the import)
    // a declared tag is exported even when unused here if routines outside the file (`uses`) may
    // use it, or if it is a controller tag (SPEC §7.7)
    const kept = r.decls.length > 0 && (!!program.uses?.length || r.decls.some((d) => d.scope === "controller") || ctx.operandDecls.has(r.key));
    if (!r.uses.length && !r.io && !r.decls.some((d) => d.initial !== undefined || d.initialText !== undefined || d.elements !== undefined || d.values !== undefined) && !kept) {
      if (r.decls.length && !flagged.has(r.key)) {
        diags.push(warning("W404", (firstDecl as TagDecl).name.span, `tag \`${canonical}\` is declared but never used`));
      }
      // decided 2026-12-01: a declared tag is exported even when nothing uses it (a Studio tag
      // brought back by the import stays in the program)
      if (!r.decls.length) continue;
    }
    // an io description wins over a `tag` line's (SPEC §7.6)
    const description = r.io?.description ?? r.decls.find((d) => d.description !== undefined)?.description;
    const info: TagInfo = {
      name: canonical,
      type: typeOf.get(r.key) ?? "BOOL",
      declared: typedDecl(r) !== undefined,
      uses: r.uses.map((u) => u.span),
    };
    const writes = r.uses.filter((u) => ctx.writes.has(`${r.key}|${u.span.line}|${u.span.col}`)).map((u) => u.span);
    if (writes.length) info.writes = writes;
    const both = writes.filter((w) => ctx.readWrites.has(`${r.key}|${w.line}|${w.col}`));
    if (both.length) info.readWrites = both;
    const decl = r.decls.find((d) => d.type !== undefined) ?? r.decls[0];
    if (decl) info.declaredAt = { span: decl.name.span, by: "tag" };
    else if (r.io) info.declaredAt = { span: r.io.name.span, by: "io" };
    if (description !== undefined) info.description = description;
    if (r.io) info.address = r.io.address.text;
    // scope (SPEC §7.7): the `controller` block; a tag is at one scope only
    const scoped = [...r.decls.map((d) => ({ scope: d.scope, span: d.name.span })), ...(r.io ? [{ scope: r.io.scope, span: r.io.name.span }] : [])];
    const ctl = scoped.find((x) => x.scope === "controller");
    const prog = scoped.find((x) => x.scope === undefined);
    if (ctl && prog) {
      const later = cmpSpan(ctl.span, prog.span) > 0 ? ctl : prog;
      const first = later === ctl ? prog : ctl;
      diags.push(
        error("E418", later.span, `\`${canonical}\` is declared ${later === ctl ? "in the `controller` block" : "as a program tag"} here and ${first === ctl ? "in the `controller` block" : "as a program tag"} at line ${first.span.line}`,
          "a tag lives at one scope: keep one of the two lines"),
      );
    } else if (ctl) info.scope = "controller";
    const valued = r.decls.find((d) => d.valueSpan !== undefined);
    if (valued && r.io) {
      diags.push(error("E417", valued.valueSpan!, `\`${canonical}\` is an I/O point: its value comes from the module, it can't have one of its own`));
    } else if (valued?.initial !== undefined) info.initial = valued.initial;
    else if (valued?.initialText !== undefined) info.initialText = valued.initialText;
    // a MESSAGE's setup (decided 2026-11-30), as written
    const message = r.decls.find((d) => d.type === "MESSAGE" && d.values?.length);
    if (message) info.values = message.values!.map((v) => ({ path: v.path, value: v.value }));
    const struct = r.decls.find((d) => d.udt !== undefined);
    if (struct) {
      info.udt = struct.udt!;
      const values = (struct.values ?? []).map((v) => ({ path: v.path, value: v.value }));
      // a member timer's preset from its box (`[TON p.t 2s]`), unless a value line gives one
      for (const [k, p] of ctx.presets) {
        if (!k.startsWith(`${r.key}.`) && !k.startsWith(`${r.key}[`)) continue;
        const path = k.slice(r.key.length).replace(/^\./, "");
        if (!values.some((v) => v.path.toLowerCase() === path)) values.push({ path, value: p.value });
      }
      if (values.length) info.values = values;
    }
    const array = r.decls.find((d) => d.dims !== undefined);
    if (array) {
      info.dims = array.dims!;
      const elements = [...(array.elements ?? [])];
      // a TIMER / COUNTER array's presets from its boxes (`[TON t[1] 2s]`), unless a value line gives one
      for (const [k, p] of ctx.presets) {
        const m = /^(.+)\[(\d+)\]$/.exec(k);
        if (m && m[1] === r.key && !elements.some((e) => e.index === Number(m[2]))) elements.push({ index: Number(m[2]), value: p.value });
      }
      if (elements.length) info.elements = elements.sort((a, b) => a.index - b.index);
    }
    const pre = ctx.presets.get(r.key);
    if (pre && info.initial === undefined) info.initial = pre.value;
    else if (pre && info.initial !== pre.value) {
      diags.push(error("E809", pre.span, `\`${canonical}\` has a preset here and another on its \`tag\` line`, "keep one of the two"));
    }
    infos.push(info);
  }

  likelyTypos(ctx, sortedRecs, flagged);

  infos.sort((a, b) => {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return infos;
}

/**
 * W400: a likely typo = a tag used once whose name is close to an established tag (used at least
 * twice, or declared). Tags used once with no such neighbour are normal in a draft (most outputs
 * are written once), so they get no warning; neither do pairs like valve_a / valve_b that are
 * both used once.
 */
function likelyTypos(ctx: TagContext, sortedRecs: readonly Rec[], flagged: ReadonlySet<string>): void {
  const allNames = sortedRecs.map((r) => ({
    key: r.key,
    name: r.decls[0]?.name.text ?? r.io?.name.text ?? r.uses[0]?.name ?? r.key,
    uses: r.uses.length,
    established: r.uses.length >= 2 || r.decls.length > 0 || r.io !== undefined,
  }));
  for (const r of sortedRecs) {
    if (r.uses.length !== 1 || r.decls.length || r.io || flagged.has(r.key)) continue;
    const mine = allNames.find((n) => n.key === r.key) as { name: string };
    let best: { name: string; d: number; uses: number } | undefined;
    for (const o of allNames) {
      if (o.key === r.key || !o.established || flagged.has(o.key)) continue;
      const d = distance(r.key, o.key);
      if (d > 2 || d * 2 > Math.max(r.key.length, o.key.length)) continue;
      if (!best || d < best.d || (d === best.d && o.uses > best.uses)) best = { name: o.name, d, uses: o.uses };
    }
    if (!best) continue;
    const span = (r.uses[0] as Use).span;
    ctx.diags.push(
      warning(
        "W400",
        span,
        `\`${mine.name}\` is used only once; did you mean \`${best.name}\`?`,
        `if it is a typo, write \`${best.name}\``,
      ),
    );
  }
}
