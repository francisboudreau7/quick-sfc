/**
 * The cross reference (Phase 6e) without the DOM: for each tag, where it is declared, the
 * routines using it with a count, and each use (routine, line, read or write, the line's text).
 * Unit-tested in test/app.
 */
import type { Span } from "../src/model/diagnostics.js";
import type { TagInfo } from "../src/model/graph.js";
import { routineAtLine } from "./routines.js";

export interface XrefUse {
  span: Span;
  /** The routine holding the use ("" outside every routine). */
  routine: string;
  write: boolean;
  /** The line's text, trimmed. */
  text: string;
}

export interface XrefRow {
  name: string;
  type: string;
  /** "tag line 3", "io line 5", or "from its uses" (no declaration). */
  declared: string;
  declaredAt?: Span;
  /** The routines using it, in the file's order, with their number of uses. */
  routines: Array<{ name: string; count: number }>;
  uses: XrefUse[];
  reads: number;
  writes: number;
}

type RoutineLines = { name: string; lines: { from: number; to: number } };

/** `t`'s type as the table shows it: `DINT[4]`, a structure's type name. */
function typeText(t: TagInfo): string {
  const base = t.udt ?? t.type;
  return t.dims !== undefined ? `${base}[${t.dims}]` : base;
}

/** One row per tag, in the order given; `lines`: the source's lines (line 1 first). */
export function crossReference(tags: readonly TagInfo[], routines: readonly RoutineLines[], lines: readonly string[]): XrefRow[] {
  return tags.map((t) => {
    const written = new Set((t.writes ?? []).map((w) => `${w.line}:${w.col}`));
    const uses = [...t.uses]
      .sort((a, b) => a.line - b.line || a.col - b.col)
      .map((span): XrefUse => {
        const i = routineAtLine(routines, span.line);
        return { span, routine: i >= 0 ? routines[i]!.name : "", write: written.has(`${span.line}:${span.col}`), text: (lines[span.line - 1] ?? "").trim() };
      });
    const counts = new Map<string, number>();
    for (const u of uses) counts.set(u.routine, (counts.get(u.routine) ?? 0) + 1);
    const order = routines.map((r) => r.name);
    const byFile = [...counts].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
    const writes = uses.filter((u) => u.write).length;
    const row: XrefRow = {
      name: t.name,
      type: typeText(t),
      declared: t.declaredAt ? `${t.declaredAt.by} line ${t.declaredAt.span.line}` : "from its uses",
      routines: byFile.map(([name, count]) => ({ name, count })),
      uses,
      reads: uses.length - writes,
      writes,
    };
    if (t.declaredAt) row.declaredAt = t.declaredAt.span;
    return row;
  });
}

/** `main (3) · fill_seq (1)`; uses outside every routine count as "(file)". */
export function routinesText(row: Pick<XrefRow, "routines">): string {
  return row.routines.map((r) => `${r.name || "(file)"} (${r.count})`).join(" · ");
}
