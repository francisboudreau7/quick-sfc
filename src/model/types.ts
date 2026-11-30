/**
 * The data types qSFC declares (SPEC §7.4), and what each integer type holds (Phase 6a-1:
 * SINT, INT, LINT besides DINT). One table for the parser, the tag analysis, the export, the
 * import and the simulation.
 */
import type { TagType } from "./ast.js";

/** Every type a `tag` line can name. */
export const TAG_TYPES: readonly TagType[] = ["BOOL", "SINT", "INT", "DINT", "LINT", "REAL", "TIMER", "COUNTER", "SFC_STEP", "SFC_ACTION"];

/** The types a user writes (SFC_STEP and SFC_ACTION are for other routines' elements). */
export const USER_TYPES = "BOOL, SINT, INT, DINT, LINT, REAL, TIMER, COUNTER";

export type IntegerType = "SINT" | "INT" | "DINT" | "LINT";

/** Bits and range of each integer type (Logix: two's complement). */
export const INTEGER: Readonly<Record<IntegerType, { bits: number; min: bigint; max: bigint; what: string }>> = {
  SINT: { bits: 8, min: -128n, max: 127n, what: "8-bit integer" },
  INT: { bits: 16, min: -32768n, max: 32767n, what: "16-bit integer" },
  DINT: { bits: 32, min: -2147483648n, max: 2147483647n, what: "32-bit integer" },
  LINT: { bits: 64, min: -9223372036854775808n, max: 9223372036854775807n, what: "64-bit integer" },
};

export const isInteger = (t: TagType | undefined): t is IntegerType => t !== undefined && t in INTEGER;

/** The written value as a whole number of the type, or undefined when it isn't one (or out of range). */
export function integerValue(type: IntegerType, text: string): number | undefined {
  if (!/^[+-]?\d+$/.test(text)) return undefined;
  const v = BigInt(text);
  const r = INTEGER[type];
  return v < r.min || v > r.max ? undefined : Number(v);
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
  return { value: Number(BigInt.asIntN(r.bits, b)), overflow: true };
}
