/**
 * Logix ST forms found importing real programs (LogixLibraries, 2026-11-30): `/* … *\/` block
 * comments, GSV / SSV's object names, a structure or an array passed whole to an instruction.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";

const errors = (...lines: string[]): string[] =>
  compile([...lines, ""].join("\n"), { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
const tagNames = (...lines: string[]): string[] => compile([...lines, ""].join("\n"), { fileName: "t.qsfc" }).tags.map((t) => t.name).sort();

describe("Logix ST forms", () => {
  it("a /* */ comment, on one line or several, holds no tags", () => {
    expect(tagNames("tag n : DINT", "st main", "  /*", "  Generates precision pulses", "  */", "  n := 1; /* the count */")).toEqual(["n"]);
  });
  it("GSV / SSV: the class, the instance and the attribute aren't tags; the last argument is", () => {
    expect(tagNames("tag t : LINT", "st main", "  GSV(WallClockTime, , CurrentValue, t);", "ladder r", "rung go [SSV Task MainTask Rate t]")).toEqual(["go", "t"]);
  });
  it("a structure or an array passed whole to an instruction is a use, not E403", () => {
    expect(errors("type V", "  x : REAL", "end", "tag a : V", "tag b : V", "tag arr : ARRAY[0..3] OF DINT", "tag n : DINT", "st main", "  COP(a, b, 1);", "  SIZE(arr, 0, n);", "ladder r", "rung go [COP arr arr 2]")).toEqual([]);
    expect(errors("type V", "  x : REAL", "end", "tag a : V", "tag b : V", "st main", "  b := a;")).toEqual(["E403 `b` is a structure: use one of its members, `b.member`", "E403 `a` is a structure: use one of its members, `a.member`"]);
  });
});
