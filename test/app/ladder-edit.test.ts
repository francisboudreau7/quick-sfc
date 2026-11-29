import { describe, expect, it } from "vitest";
import {
  alignRung,
  emptyRow,
  guides,
  ladderMask,
  nextPart,
  nextRow,
  rungAt,
  rungInBars,
  rungsOf,
  rungStudioText,
  studioPaste,
  toggleContact,
  wrapInBranch,
} from "../../app/ladder-edit.js";

const FILE = [
  "init a", //            0
  "-- go -> a", //        1
  "",
  "ladder main", //       3
  "rung | start_btn |  NOT stop_btn  ( motor )", // 4
  "     | motor     |", // 5
  "rung part_in  [TON t1 2s]", // 6
  "",
  "st calc", //           8
  "  rung := 1;", //      9
];

describe("ladder editing aids (Phase 5d)", () => {
  it("knows which lines are ladder, and the rungs", () => {
    expect(ladderMask(FILE)).toEqual([false, false, false, false, true, true, true, true, false, false]);
    expect(rungAt(FILE, 5)).toEqual({ from: 4, to: 5, top: 4 });
    expect(rungAt(FILE, 9)).toBeUndefined();
    expect(rungsOf(FILE)).toEqual([
      { from: 4, to: 5, top: 4, n: 0 },
      { from: 6, to: 6, top: 6, n: 1 },
    ]);
  });

  it("counts the // lines directly above a rung as part of it", () => {
    const f = ["ladder main", "// a note", "", "// Start / stop", "// held", "rung a  ( b )", "  // not a row", "rung c  ( d )"];
    expect(rungAt(f, 5)).toEqual({ from: 5, to: 5, top: 3 });
    expect(rungAt(f, 3)).toBeUndefined();
    expect(rungAt(f, 6)).toBeUndefined();
    expect(rungsOf(f).map((r) => [r.top, r.from, r.to])).toEqual([[3, 5, 5], [6, 7, 7]]);
  });

  it("lines up the closing bars as you type", () => {
    expect(alignRung(["rung | start_btnX |  ( m )", "     | motor     |"])).toEqual(["rung | start_btnX |  ( m )", "     | motor      |"]);
    expect(alignRung(["rung | a |  ( m )", "     | motor     |"])).toEqual(["rung | a     |  ( m )", "     | motor |"]);
    // nested: the inner branch is lined up; the outer one is left to Tidy (E802 says so)
    expect(alignRung(["rung | a  | x |   |  ( m )", "     |    | yy |  |", "     | b         |"])).toEqual([
      "rung | a  | x  |   |  ( m )",
      "     |    | yy |  |",
      "     | b         |",
    ]);
  });

  it("Enter on a branch row opens the next row; on an empty row it leaves", () => {
    expect(nextRow("rung | start_btn |  ( m )", 16)).toEqual({ text: "     |           |", cursor: 7 });
    expect(nextRow("  | ready  | ( lamp )", 20)).toEqual({ text: "           | ", cursor: 13 });
    expect(nextRow("rung a  ( m )", 6)).toBeUndefined();
    expect(emptyRow("     |     |")).toBe(true);
    expect(emptyRow("     | a   |")).toBe(false);
  });

  it("Tab goes to the next part of the rung", () => {
    const lines = ["rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |"];
    expect(nextPart(lines, 0, 0, 1, 0, 1)).toEqual({ line: 0, col: 7 });
    expect(nextPart(lines, 0, 7, 1, 0, 1)).toEqual({ line: 0, col: 20 });
    expect(nextPart(lines, 0, 37, 1, 0, 1)).toEqual({ line: 1, col: 7 });
    expect(nextPart(lines, 1, 7, -1, 0, 1)).toEqual({ line: 0, col: 34 });
  });

  it("wraps a selection in a branch, toggles a contact", () => {
    expect(wrapInBranch("rung start_btn  ( m )", 5, 14)).toEqual({ first: "rung | start_btn |  ( m )", second: "     |           |" });
    expect(toggleContact("rung start_btn  ( m )", 7)).toEqual({ text: "rung NOT start_btn  ( m )", col: 11 });
    expect(toggleContact("rung NOT start_btn  ( m )", 11)).toEqual({ text: "rung start_btn  ( m )", col: 7 });
    expect(toggleContact("rung a  ( motor )", 11)).toBeUndefined();
  });

  it("Studio text: hover, paste, rewrite in bars", () => {
    expect(rungStudioText(["rung | a |  NOT b  ( c )", "     | d |"])).toBe("[XIC(a),XIC(d)]XIO(b)OTE(c);");
    expect(studioPaste("XIC(a)[XIO(b),XIC(c)]OTE(d);\nJSR(x,0);")).toEqual(["rung a  | NOT b |  ( d )", "        | c     |", "rung [call x]"]);
    expect(studioPaste("x := 1;")).toBeUndefined();
    expect(rungInBars(['rung a OR b  ( c )  "Hi"'])).toEqual(['rung | a |  ( c )  "Hi"', "     | b |"]);
  });

  it("guides join the bars of a branch across a nested row", () => {
    const lines = ["rung | a  | x |  ( m )", "     |    | y |", "     | b       |"];
    // column 5 has bars on lines 0, 1, 2: no gap. The nested branch at 10 has bars on 0 and 1.
    expect(guides(lines, 0, 2)).toEqual([]);
    const gap = ["rung auto", "  | ( pump )", "  | ready  | ( lamp )", "           | [TON t2 5s]", "  | ( x )"];
    expect(guides(gap, 0, 4)).toEqual([{ line: 3, col: 2 }]);
  });
});

import { completeLine } from "../../app/complete.js";

describe("completion in rungs (Phase 5d)", () => {
  const info = {
    steps: [],
    tags: [
      { name: "t1", type: "TIMER", declared: false, uses: [] },
      { name: "lamp", type: "BOOL", declared: false, uses: [] },
    ],
    routines: [{ name: "seq", kind: "sfc" as const }],
  };
  const labels = (line: string) => completeLine(line, line.length, info as never)?.options.map((o) => o.label) ?? [];
  it("after ( the coil kinds and tags; after [ the instructions; then tags of the right type", () => {
    expect(labels("rung a  (")).toEqual(expect.arrayContaining(["L", "U", "set", "reset", "lamp"]));
    expect(labels("rung a  [")).toEqual(expect.arrayContaining(["TON", "CTU", "call", "RES"]));
    expect(labels("rung a  [call ")).toEqual(["seq"]);
    expect(completeLine("rung a  [TON ", 13, info as never)?.options.find((o) => o.label === "t1")?.boost).toBe(2);
  });
});
