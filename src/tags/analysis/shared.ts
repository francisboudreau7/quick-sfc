/**
 * Types, names and small helpers shared by the stages of the tag analysis (src/tags/analyze.ts).
 */
import { type OperandKind, type IoEntry, type TagDecl, READABLE_MEMBERS } from "../../model/ast.js";
import type { Span } from "../../model/diagnostics.js";
import type { Tok } from "../lexer.js";

export const STEP_MEMBERS = [
  "X", "FS", "SA", "LS", "DN", "OV", "T", "PRE", "TMax", "Count", "Reset", "PauseTimer",
  "AlarmEn", "AlarmLow", "AlarmHigh", "LimitLow", "LimitHigh", "Status",
];
/** Readable members (SPEC §7.3, Phase 4c): `.active` `.done` `.time` `.first`. */
export const READABLE = Object.keys(READABLE_MEMBERS);
/** Members of an SFC_ACTION tag (`Action_005.Q`). */
export const ACTION_MEMBERS = ["Status", "A", "Q", "PauseTimer", "PRE", "T", "Count"];
export const MEMBER_BY_KEY = new Map<string, string>([
  ...STEP_MEMBERS.map((m): [string, string] => [m.toLowerCase(), m]),
  ...Object.entries(READABLE_MEMBERS),
]);

export const QSFC_KEYWORDS = new Set([
  "program", "sfc", "st", "call", "tag", "init", "step", "select", "parallel", "end", "course", "author", "io", "uses", "controller",
]);
export const RESERVED_RE = /^(step|tran|action)_\d+$/i;
export const MAX_TAG_NAME = 40;

/**
 * A `call name;` statement or a `JSR(name, ...)` call found in the ST (SPEC §4.5), or the routine
 * of an `SFR(routine, step)` / `SFP(routine, Execute)` instruction (not a call).
 */
export interface CallRef {
  /** Called routine, as written. */
  name: string;
  span: Span;
  via: "call" | "jsr" | "sfr" | "sfp";
  /** SFR / SFP: the second argument (a step, or Execute / Pause), when it is a name. */
  arg?: { text: string; span: Span };
  /** Routine the call is written in (as written; "" for a header-less first routine). */
  from: string;
}

/**
 * A Studio operand named in the code that is not an element of the file (`Step_017.DN`): a step,
 * transition or action of a routine that isn't in the file (SPEC §7.3). Not a tag of the file;
 * its number is reserved, so no element of the file gets it (SPEC §8.2).
 */
export interface OutsideRef {
  kind: OperandKind;
  number: number;
  /** As written, e.g. `Step_017`. */
  name: string;
  span: Span;
}

export type EvType = "BOOL" | "DINT" | "REAL" | "STRING";

export interface Use {
  name: string;
  span: Span;
}
/** Evidence of a tag's type, from one place in the code. */
export interface Ev {
  type: EvType;
  /** Weak evidence: only `0`/`1` assigned (compatible with every numeric type). */
  weak: boolean;
  /** A decimal literal written into the tag (`n := 1.5`): wrong for a declared integer. */
  literal?: boolean;
  /** From AND / OR / XOR / NOT: a BOOL, or an integer combined bit by bit (Logix). */
  logic?: boolean;
  span: Span;
  tag: string;
}
/** Everything known about one tag (by its key). */
export interface Rec {
  key: string;
  uses: Use[];
  decls: TagDecl[];
  ev: Ev[];
  /** The `io` line mapping this tag (SPEC §7.6), the first one when it is mapped twice (E415). */
  io?: IoEntry;
}
export interface Ref {
  key: string;
  name: string;
  span: Span;
}

export const spanOf = (t: Tok): Span => ({ line: t.line, col: t.col, endLine: t.line, endCol: t.end });
export const cmpSpan = (a: Span, b: Span): number => a.line - b.line || a.col - b.col;

export function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0] ?? 0;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j] ?? 0;
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      prev[j] = Math.min(up + 1, (prev[j - 1] ?? 0) + 1, diag + cost);
      diag = up;
    }
  }
  return prev[b.length] ?? 0;
}

/** Closest candidate within `max` edits, case-insensitive; ties keep the first. */
export function closest(name: string, candidates: string[], max: number): string | undefined {
  let best: string | undefined;
  let bestD = max + 1;
  for (const c of candidates) {
    const d = distance(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}
