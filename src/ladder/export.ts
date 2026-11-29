/**
 * Rungs as Studio's neutral text (SPEC §4.6, L5X_GUIDE §5): instructions back to back, branches
 * `[a,b]`, `;` at the end. Timers and counters are `TON(t,?,?)`: the preset is in the tag's data.
 */
import type { LNode, RungNode } from "./model.js";

/** `ref` rewrites a tag reference (a step member → its operand, `t1.done` → `t1.DN`). */
export function rungText(rung: RungNode, ref: (text: string) => string): string {
  if (rung.neutral) return ref(rung.neutral.text);
  return `${nodeText(rung.body!, ref)};`;
}

export function nodeText(n: LNode, ref: (text: string) => string): string {
  const r = (t: string) => ref(t);
  switch (n.k) {
    case "ser":
      return n.items.map((i) => nodeText(i, ref)).join("");
    case "par":
      return `[${n.rows.map((x) => nodeText(x, ref)).join(",")}]`;
    case "no":
      return `XIC(${r(n.tag.text)})`;
    case "nc":
      return `XIO(${r(n.tag.text)})`;
    case "cmp":
      return `${n.op}(${r(n.a.text)},${r(n.b.text)})`;
    case "rising":
      return `XIC(${r(n.tag.text)})ONS(${n.storage})`;
    case "coil":
      return `OT${n.q}(${r(n.tag.text)})`;
    case "box": {
      if (n.assign) {
        const dest = r(n.assign.target.text);
        const expr = n.assign.expr.text.trim();
        if (n.name === "MOV") return `MOV(${r(expr)},${dest})`;
        if (n.name === "CPT") return `CPT(${dest},${r(expr)})`;
        const m = /^(.+?)\s*[-+*/]\s*(.+)$/.exec(expr)!;
        return `${n.name}(${r(m[1]!)},${r(m[2]!)},${dest})`;
      }
      const args = n.args.map((a) => a.text);
      if ((n.name === "TON" || n.name === "TOF" || n.name === "RTO" || n.name === "CTU" || n.name === "CTD") && args.length < 3) {
        return `${n.name}(${r(args[0]!)},?,?)`;
      }
      if (n.name === "JSR" && args.length === 1) return `JSR(${args[0]},0)`;
      return `${n.name}(${args.map(r).join(",")})`;
    }
  }
}
