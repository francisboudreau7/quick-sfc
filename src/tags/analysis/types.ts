/**
 * Stage 4 of the tag analysis: one type per tag. Tags assigned to each other form a group with one
 * type: the declared one, else a ladder box's (TIMER / COUNTER), else the evidence's (BOOL, or
 * DINT / REAL); conflicting evidence is E404.
 */
import type { TagDecl, TagType } from "../../model/ast.js";
import { isInteger } from "../../model/types.js";
import { error } from "../../model/diagnostics.js";
import type { TagContext } from "./context.js";
import { type Ev, type Rec, cmpSpan } from "./shared.js";

export const typedDecl = (r: Rec): TagDecl | undefined => r.decls.find((d) => d.type);

/** The records sorted by key (the order of the report). */
export const sortedRecords = (ctx: TagContext): Rec[] => [...ctx.recs.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

/** The type of every tag, by key. */
export function decideTypes(ctx: TagContext, sortedRecs: readonly Rec[]): Map<string, TagType> {
  const { diags, structured } = ctx;
  const groups = new Map<string, Rec[]>();
  for (const r of sortedRecs) {
    const g = groups.get(ctx.find(r.key));
    if (g) g.push(r);
    else groups.set(ctx.find(r.key), [r]);
  }
  const typeOf = new Map<string, TagType>();
  for (const members of groups.values()) {
    const declRec = members.find((m) => typedDecl(m));
    const D = declRec ? typedDecl(declRec) : undefined;
    const evs = members.flatMap((m) => m.ev).sort((a, b) => cmpSpan(a.span, b.span));
    let T: TagType = "BOOL";
    const S = members.map((m) => structured.get(m.key)).find((x) => x !== undefined);
    if (S && D?.type && D.type !== S.type) {
      diags.push(error("E404", S.span, `\`${D.name.text}\` is used as a ${S.type} here but declared as ${D.type} (line ${D.name.span.line})`, "fix the box or the `tag` line"));
    }
    if (S && !D?.type) {
      T = S.type;
      const bad = evs.find((e) => !e.weak);
      if (bad) {
        diags.push(
          error("E404", bad.span, `\`${bad.tag}\` is a ${S.type} (line ${S.span.line}): it can't be used as ${bad.type}`,
            `use a member, e.g. \`${bad.tag}.${S.type === "TIMER" ? "DN" : "DN"}\``),
        );
      }
    } else if (D?.type) {
      T = D.type;
      // evidence on a declared tag is checked against its own declaration: tags of different
      // numeric types may be assigned to each other (`n := x`), Logix converts
      const ownDecl = (e: Ev): TagDecl | undefined => {
        const m = members.find((x) => x.key === e.tag.toLowerCase());
        return m ? typedDecl(m) : undefined;
      };
      const conflicts = (e: Ev): boolean => {
        const own = ownDecl(e);
        const t = own?.type ?? T;
        if (t === "TIMER" || t === "SFC_STEP" || t === "SFC_ACTION" || t === "STRUCT") return true;
        if (t === "BOOL") return e.type !== "BOOL";
        if (t === "STRING") return e.type !== "STRING";
        if (e.type === "STRING") return true;
        // a declared integer in REAL math (`v := n * 2.5`, `n := x * 2.5`, `n > 2.5`): Logix converts
        // it, rounding to the nearest when it is written; REAL evidence on an undeclared tag of an
        // integer's group still conflicts (its type is ambiguous)
        // and a declared integer in AND / OR / XOR / NOT is combined bit by bit (`Out := PCmd AND Exists`)
        if (isInteger(t)) return (e.type === "BOOL" && !e.weak && !(e.logic && own)) || (e.type === "REAL" && (!own || !!e.literal));
        return e.type === "BOOL" && !e.weak;
      };
      const badEv = evs.find(conflicts);
      if (badEv) {
        const bd = ownDecl(badEv) ?? D;
        diags.push(
          error(
            "E404",
            badEv.span,
            `\`${badEv.tag}\` is used as ${badEv.type} (line ${badEv.span.line}) but declared as ${bd.type} (line ${bd.name.span.line})`,
            "fix the use or the `tag` line",
          ),
        );
      }
    } else {
      const strong = evs.filter((e) => !e.weak);
      const e1 = strong[0];
      if (e1) {
        // three kinds: BOOL, a number (DINT / REAL), a STRING
        const kind = (e: Ev): string => (e.type === "BOOL" || e.type === "STRING" ? e.type : "NUM");
        const isB = (e: Ev): boolean => e.type === "BOOL";
        const e2 = strong.find((e) => kind(e) !== kind(e1));
        const numeric = strong.filter((e) => kind(e) === "NUM");
        const numT: TagType = numeric.some((e) => e.type === "REAL") ? "REAL" : "DINT";
        T = kind(e1) === "NUM" ? numT : (e1.type as TagType);
        if (e2) {
          const num = isB(e1) ? e2 : e1;
          const sug = kind(e1) === "STRING" || kind(e2) === "STRING" ? (isB(e1) || isB(e2) ? "STRING" : numT) : numeric.some((e) => e.type === "REAL") ? "REAL" : num.type;
          const msg =
            e1.tag.toLowerCase() === e2.tag.toLowerCase()
              ? `\`${e1.tag}\` is used as ${e1.type} (line ${e1.span.line}) and as ${e2.type} (line ${e2.span.line}): add \`tag ${e1.tag} : ${sug}\``
              : `\`${e2.tag}\` is used as ${e2.type} (line ${e2.span.line}) but \`${e1.tag}\` (same type through an assignment) is used as ${e1.type} (line ${e1.span.line}): add a \`tag\` line`;
          diags.push(error("E404", e2.span, msg, `declare the type, e.g. \`tag ${e1.tag} : ${sug}\``));
        }
      }
    }
    for (const m of members) typeOf.set(m.key, typedDecl(m)?.type ?? T);
  }
  return typeOf;
}
