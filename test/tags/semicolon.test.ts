/**
 * E422 (decided 2026-12-02, replacing the warning W402): every ST statement ends with `;`, in
 * actions and ST routines, between statements too, and after END_IF, END_CASE, … EXIT, RETURN.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";

const e422 = (...lines: string[]) =>
  compile([...lines, ""].join("\n"), { fileName: "t.qsfc" })
    .diagnostics.filter((d) => d.code === "E422")
    .map((d) => `${d.span.line}:${d.span.col} ${d.message} → ${d.fix?.text}`);
const st = (...body: string[]) => e422("tag x : DINT", "tag y : DINT", "tag n : DINT", "st main", ...body.map((l) => `  ${l}`));

describe("E422: an ST statement ends with `;`", () => {
  it("between two statements, at the end, and on one line", () => {
    expect(st("x := 1", "y := 2;")).toEqual(["5:8 `x := 1` doesn't end with `;` → 1;"]);
    expect(st("x := 1;", "y := 2")).toEqual(["6:8 `y := 2` doesn't end with `;` → 2;"]);
    expect(st("x := 1 y := 2;")).toEqual(["5:8 `x := 1` doesn't end with `;` → 1;"]);
  });

  it("in an action", () => {
    expect(e422("init idle", "  x := 1", "  y := 2;", "-- go -> idle")).toEqual(["2:8 `x := 1` doesn't end with `;` → 1;"]);
  });

  it("before END_IF / ELSE, and after END_IF", () => {
    expect(st("IF x > 1 THEN", "  x := 0", "ELSE", "  y := 1", "END_IF")).toEqual([
      "6:10 `x := 0` doesn't end with `;` → 0;",
      "8:10 `y := 1` doesn't end with `;` → 1;",
      "9:3 `END_IF` doesn't end with `;` → END_IF;",
    ]);
  });

  it("call, and a function call", () => {
    expect(e422("st main", "  call seq", "  SFR(seq, idle)", "", "sfc seq", "init idle", "-- go -> idle")).toEqual([
      "2:8 `call seq` doesn't end with `;` → seq;",
      "3:16 `SFR(seq, idle)` doesn't end with `;` → );",
    ]);
  });

  it("CASE: a label alone needs none, a branch's statement does", () => {
    expect(st("CASE n OF", "  0:", "    IF x > 1 THEN", "      y := 1;", "    END_IF;", "  1, 2: x := 1", "  -3..5: x := 2;", "END_CASE;")).toEqual([
      "10:16 `1, 2: x := 1` doesn't end with `;` → 1;",
    ]);
  });

  it("none for correct code: a statement on several lines, sugar lines, comments", () => {
    expect(st("x := n +", "  2; // done", "(* more *)")).toEqual([]);
    expect(e422("init idle", "  on lamp", "  set y // latch", "-- go -> idle")).toEqual([]);
  });

  it("is an error", () => {
    const d = compile("tag x : DINT\nst main\n  x := 1\n", { fileName: "t.qsfc" }).diagnostics.find((x) => x.code === "E422");
    expect(d?.severity).toBe("error");
  });
});
