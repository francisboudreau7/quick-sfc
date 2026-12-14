/**
 * The data types qSFC declares (SPEC §7.4), and what each integer type holds (Phase 6a-1:
 * SINT, INT, LINT besides DINT; the unsigned USINT, UINT, UDINT, ULINT of Logix v32). One table for the parser, the tag analysis, the export, the
 * import and the simulation.
 */
import type { TagType } from "./ast.js";

/** Every type a `tag` line can name. */
export const TAG_TYPES: readonly TagType[] = ["BOOL", "SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT", "REAL", "LREAL", "STRING", "TIMER", "COUNTER", "MESSAGE", "MODULE", "SFC_STEP", "SFC_ACTION"];

/** The types a user writes (SFC_STEP and SFC_ACTION are for other routines' elements). */
export const USER_TYPES = "BOOL, SINT, INT, DINT, LINT, USINT, UINT, UDINT, ULINT, REAL, LREAL, STRING, TIMER, COUNTER, MESSAGE, FBD_TIMER, FBD_COUNTER, FBD_ONESHOT";

/** The types of a single number or bit: what an Add-On Instruction's `in` / `out` parameter may be. */
export const ATOMIC_TYPES: readonly string[] = ["BOOL", "SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT", "REAL", "LREAL"];

/** A floating-point type: REAL (32 bits) or LREAL (64 bits, Logix v32). */
export const isFloat = (t: string | undefined): boolean => t === "REAL" || t === "LREAL";

/** The types qSFC declares by name (not a structure). */
export const SCALAR_TYPES: readonly string[] = [...ATOMIC_TYPES, "STRING", "TIMER", "COUNTER"];

/**
 * Types qSFC carries without simulating them (decided 2026-11-30): a MESSAGE tag (the MSG
 * instruction's) with its setup on value lines, and MODULE, only an Add-On Instruction's InOut
 * parameter (its argument is a module's name).
 */
export const CARRIED_TYPES: readonly string[] = ["MESSAGE", "MODULE"];

export type IntegerType = "SINT" | "INT" | "DINT" | "LINT" | "USINT" | "UINT" | "UDINT" | "ULINT";

/** Bits and range of each integer type (Logix: two's complement). */
export const INTEGER: Readonly<Record<IntegerType, { bits: number; min: bigint; max: bigint; what: string }>> = {
  SINT: { bits: 8, min: -128n, max: 127n, what: "8-bit integer" },
  INT: { bits: 16, min: -32768n, max: 32767n, what: "16-bit integer" },
  DINT: { bits: 32, min: -2147483648n, max: 2147483647n, what: "32-bit integer" },
  LINT: { bits: 64, min: -9223372036854775808n, max: 9223372036854775807n, what: "64-bit integer" },
  USINT: { bits: 8, min: 0n, max: 255n, what: "8-bit unsigned integer" },
  UINT: { bits: 16, min: 0n, max: 65535n, what: "16-bit unsigned integer" },
  UDINT: { bits: 32, min: 0n, max: 4294967295n, what: "32-bit unsigned integer" },
  ULINT: { bits: 64, min: 0n, max: 18446744073709551615n, what: "64-bit unsigned integer" },
};

export const isInteger = (t: TagType | undefined): t is IntegerType => t !== undefined && t in INTEGER;

/** The written value as a whole number of the type, or undefined when it isn't one (or out of range). */
export function integerValue(type: IntegerType, text: string): number | undefined {
  if (!/^[+-]?\d+$/.test(text)) return undefined;
  const v = BigInt(text);
  const r = INTEGER[type];
  return v < r.min || v > r.max ? undefined : Number(v);
}

/**
 * An integer as the L5X writes it, held to the type's range: a 64-bit limit kept as a JavaScript
 * number (9223372036854775807 reads as …808) is written as the limit itself.
 */
export function integerText(type: TagType, v: number): string {
  if (!isInteger(type)) return String(v);
  const r = INTEGER[type];
  if (!Number.isFinite(v)) return "0";
  const b = BigInt(Math.round(v));
  return String(b < r.min ? r.min : b > r.max ? r.max : b);
}

/**
 * A value as Studio may write it in Decorated data: in another radix (`16#ffff_0000`,
 * `2#0000_0101`, `8#17`) given in decimal, the bits read in the type's width (a DINT's
 * `16#ffff_0000` is -65536). Any other text is given back as it is.
 */
export function decodeRadix(raw: string, type: string | undefined): string {
  const m = /^(2|8|16)#([0-9A-Fa-f_]+)$/.exec(raw.trim());
  if (!m) return raw;
  const digits = m[2]!.replace(/_/g, "");
  if (!digits) return raw;
  const prefix = m[1] === "2" ? "0b" : m[1] === "8" ? "0o" : "0x";
  const v = BigInt(prefix + digits);
  const t = (type ?? "").toUpperCase() as TagType;
  if (t === "BOOL") return v ? "1" : "0";
  if (!isInteger(t)) return String(v);
  const r = INTEGER[t];
  return String(r.min < 0n ? BigInt.asIntN(r.bits, v) : BigInt.asUintN(r.bits, v));
}

/** Rounds to the nearest whole number, a half to the even one (2.5 -> 2, 3.5 -> 4), as Logix converts a REAL. */
export function roundHalfEven(n: number): number {
  const r = Math.round(n);
  return Math.abs(n % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * A number stored in an integer tag, as the controller does it: a REAL rounded (a half to the even
 * one), then the value wrapped to the type's width (INT 32767 + 1 = -32768). `overflow` when it
 * wrapped. (An integer division is already whole: DINT / DINT drops the fraction before this.)
 */
export function wrapInteger(type: IntegerType, n: number): { value: number; overflow: boolean } {
  const whole = roundHalfEven(n);
  if (!Number.isFinite(whole)) return { value: 0, overflow: true };
  const r = INTEGER[type];
  const b = BigInt(whole);
  if (b >= r.min && b <= r.max) return { value: whole, overflow: false };
  return { value: Number(r.min === 0n ? BigInt.asUintN(r.bits, b) : BigInt.asIntN(r.bits, b)), overflow: true };
}

// ---- STRING (Phase 6a-2): Logix's STRING, 82 characters (LEN, DATA) -----------------------------

/** Characters a Logix STRING holds. */
export const STRING_MAX = 82;

const ESCAPES: Readonly<Record<string, string>> = { "'": "'", $: "$", L: "\n", N: "\r\n", P: "\f", R: "\r", T: "\t" };

/**
 * Reads a string literal `'…'` starting at `text[i]` (a quote), with Logix's `$` escapes: `$'`,
 * `$$`, `$L` line feed, `$N` new line, `$P` form feed, `$R` return, `$T` tab, `$hh` a character
 * by its hex code. `closed` is false when it runs to the end without its closing quote.
 */
export function readStringLiteral(text: string, i: number): { value: string; end: number; closed: boolean } {
  let value = "";
  let j = i + 1;
  while (j < text.length) {
    const c = text[j]!;
    if (c === "'") return { value, end: j + 1, closed: true };
    if (c === "$" && j + 1 < text.length) {
      const hex = /^[0-9A-Fa-f]{2}$/.exec(text.slice(j + 1, j + 3));
      if (hex) {
        value += String.fromCharCode(parseInt(hex[0], 16));
        j += 3;
        continue;
      }
      const d = text[j + 1]!;
      value += ESCAPES[d.toUpperCase()] ?? ESCAPES[d] ?? d;
      j += 2;
      continue;
    }
    value += c;
    j++;
  }
  return { value, end: j, closed: false };
}

/** A character of a STRING as Logix writes it in a literal: printable ASCII as is, `'` and `$` escaped, others `$hh`. */
function escapeChar(c: string): string {
  if (c === "'") return "$'";
  if (c === "$") return "$$";
  const code = c.charCodeAt(0);
  return code >= 0x20 && code < 0x7f ? c : `$${code.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** The value as a qSFC / Logix literal: `'Batch A'`. */
export const stringLiteral = (v: string): string => `'${[...v].map(escapeChar).join("")}'`;

/**
 * The L5K data of a STRING tag: `[LEN,'DATA']`, DATA padded with `$00` to 82 characters, as
 * Studio writes it (testpack/tp19_udt_machine.L5X: `[20,'Vitesse du Convoyeur$00…']`).
 */
export function stringL5K(v: string, max = STRING_MAX): string {
  const chars = [...v].slice(0, max);
  return `[${chars.length},'${chars.map(escapeChar).join("")}${"$00".repeat(max - chars.length)}']`;
}
