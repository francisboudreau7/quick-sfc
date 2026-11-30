/**
 * E420: `==` and `!=` (C style) are not Logix operators; Studio rejects them on import. qSFC says
 * what to write (`=`, `<>`) and gives the editor a quick fix that replaces them.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";

const diags = (...lines: string[]) => compile([...lines, ""].join("\n"), { fileName: "t.qsfc" }).diagnostics;
const e420 = (...lines: string[]) => diags(...lines).filter((d) => d.code === "E420");

describe("E420: == and != are not Logix operators", () => {
  it("in a transition condition, with a fix to `=` / `<>`", () => {
    const d = e420("sfc main", "init idle", "-- start", "step fill", "-- fill.Count == 5", "step done", "-- fill.Count != 5 -> idle");
    expect(d.map((x) => [x.span.line, x.span.col, x.span.endCol, x.fix])).toEqual([
      [5, 15, 17, { label: "Write =", text: "=" }],
      [7, 15, 17, { label: "Write <>", text: "<>" }],
    ]);
    expect(d[0]!.message).toContain("write `=`");
  });

  it("in an action and in an ST routine; the rest of the line is still checked as a comparison", () => {
    const all = diags("tag n : DINT", "st main", "  IF n == 2 OR n != 3 THEN n := 4; END_IF;", "sfc seq", "init idle", "  N: n := 1;", "  N: q := n == 1;", "-- go");
    expect(all.filter((d) => d.code === "E420").map((d) => d.span.line)).toEqual([3, 3, 7]);
    expect(all.filter((d) => d.code.startsWith("E4") && d.code !== "E420")).toEqual([]); // no E404 on n
  });

  it("in a ladder rung", () => {
    const d = e420("tag n : DINT", "ladder main", "rung n == 5  ( q )", "rung n != 5  ( r )");
    expect(d.map((x) => [x.span.line, x.fix?.text])).toEqual([
      [3, "="],
      [4, "<>"],
    ]);
  });

  it("not for =, <>, <=, >=, := or text in strings and comments", () => {
    expect(
      e420("tag n : DINT", "st main", "  n := 1; // a == b, c != d", "  IF n = 1 AND n <> 2 AND n <= 3 AND n >= 0 THEN n := 2; END_IF;", "ladder lad", "rung n = 5  ( q )", "rung n <> 5  ( r )"),
    ).toEqual([]);
  });

  it("the fixed text compiles clean", () => {
    const src = ["sfc main", "init idle", "-- start", "step fill", "-- fill.Count == 5", "step done", "-- FALSE -> idle"];
    const d = e420(...src)[0]!;
    const fixed = src.map((l, i) => (i + 1 === d.span.line ? l.slice(0, d.span.col - 1) + d.fix!.text + l.slice(d.span.endCol! - 1) : l));
    expect(fixed[4]).toBe("-- fill.Count = 5");
    expect(diags(...fixed).filter((x) => x.severity === "error")).toEqual([]);
  });
});
