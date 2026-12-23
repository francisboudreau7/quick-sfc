/** Rename everywhere: what counts as the name, what is refused, and the text left lined up. */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { newNameProblem, placesText, rename, renameAt, renameTarget, type RenameTarget } from "../../app/rename.js";

const read = (lines: string[]) => {
  const source = lines.join("\n");
  const r = compile(source, { fileName: "t.qsfc" });
  expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return { r, source };
};
const target = (lines: string[], name: string): RenameTarget => {
  const { r, source } = read(lines);
  const t = renameTarget(r, source, name);
  if ("problem" in t) throw new Error(t.problem);
  return t;
};
const to = (lines: string[], name: string, next: string): string[] | string => {
  const { r, source } = read(lines);
  const t = renameTarget(r, source, name);
  if ("problem" in t) return t.problem;
  const o = rename(r, source, t, next, "t.qsfc");
  return "problem" in o ? o.problem : o.lines;
};

const PROGRAM = [
  "type Box",
  "  valve : BOOL",
  "end",
  "io",
  '  valve   Local:2:O.Data.0  "valve of the tank"',
  "end",
  "tag n : DINT",
  "tag box : Box",
  "st main",
  "  call seq; // runs valve",
  "  IF fill.done THEN SFR(seq, idle); END_IF;",
  "  Lamp := VALVE AND box.valve;",
  "",
  "sfc seq",
  "init idle",
  "-- go",
  "step fill 5s",
  "  on valve, lamp2",
  "  n := n + 1;",
  "-- ready: fill.T > 100 AND after 5s -> idle",
];

describe("rename: what is renamed", () => {
  it("a tag: its declaration and uses, not members, comments, descriptions", () => {
    const out = to(PROGRAM, "valve", "fill_valve");
    expect(out).toEqual(
      PROGRAM.map((l, i) =>
        i === 4 ? '  fill_valve Local:2:O.Data.0  "valve of the tank"' : i === 11 ? "  Lamp := fill_valve AND box.valve;" : i === 17 ? "  on fill_valve, lamp2" : l,
      ),
    );
  });

  it("a step: its line, members, jumps and SFR", () => {
    expect(to(PROGRAM, "fill", "pour")).toEqual(PROGRAM.map((l) => l.replace("fill.done", "pour.done").replace("step fill", "step pour").replace("fill.T", "pour.T")));
    expect(target(PROGRAM, "idle").at).toEqual([{ line: 11, col: 30 }, { line: 15, col: 6 }, { line: 20, col: 40 }]);
  });

  it("a routine: its header, calls, SFR; a named transition", () => {
    const t = target(PROGRAM, "seq");
    expect(t.kind).toBe("routine");
    expect(t.at).toEqual([{ line: 10, col: 8 }, { line: 11, col: 25 }, { line: 14, col: 5 }]);
    expect(target(PROGRAM, "ready").kind).toBe("transition");
    expect(placesText(t, compile(PROGRAM.join("\n")).routines)).toBe("3 places in main, seq");
  });

  it("ladder: instruction names, coil letters are not tags", () => {
    const lines = ["tag TON : BOOL", "tag l : BOOL", "ladder main", "rung TON ( l )  (L l)", "rung l  [TON t 2s]", "rung l  [TON := l]", "rung XIC(TON)TON(t2,?,?);"];
    expect(target(lines, "ton").at.map((p) => `${p.line}:${p.col}`)).toEqual(["1:5", "4:6", "6:10", "7:10"]);
    expect(target(lines, "l").at.map((p) => `${p.line}:${p.col}`)).toEqual(["2:5", "4:12", "4:20", "5:6", "6:6", "6:17"]);
  });

  it("a duration's unit and GSV's object names are not tags", () => {
    const lines = ["tag dt : ARRAY[0..6] OF DINT", "tag s : BOOL", "st main", "  GSV(WallClockTime, , DateTime, dt[0]);", "  s := DateTime;", "", "sfc q", "init a", "  L 5s", "    s := 1;", "-- after 5s -> a"];
    expect(target(lines, "s").at.map((p) => p.line)).toEqual([2, 5, 10]);
    expect(target(lines, "DateTime").at.map((p) => p.line)).toEqual([5]);
  });

  it("the statement after a CASE label", () => {
    const lines = ["tag n : DINT", "st main", "  CASE n OF", "    1:x := 0;", "    2: x := y;", "  END_CASE;"];
    expect(target(lines, "x").at.map((p) => `${p.line}:${p.col}`)).toEqual(["4:7", "5:8"]);
  });

  it("an Add-On Instruction's own names stay", () => {
    const lines = ["aoi Motor", "  in go : BOOL", "  out run : BOOL", "  ladder Logic", "  rung go ( run )", "end", "tag m : Motor", "ladder main", "rung go  [Motor m]", "rung go  ( m.go )"];
    const out = to(lines, "go", "start");
    expect(out).toEqual([...lines.slice(0, 8), "rung start  [Motor m]", "rung start  ( m.go )"]);
    expect(to(lines, "Motor", "x")).toMatch(/is an Add-On Instruction/);
  });
});

describe("rename: ladder rungs stay lined up", () => {
  const lines = ["ladder main", "rung a  | b |  | c |  ( q )", "        | d |  | e |", "rung | a | b |  | ( r )", "     |   | c |  |", "     | e        |"];
  it("a longer name moves the bars of the other rows", () => {
    expect(to(lines, "a", "start_btn")).toEqual(["ladder main", "rung start_btn  | b |  | c |  ( q )", "                | d |  | e |", "rung | start_btn | b |  | ( r )", "     |           | c |  |", "     | e                |"]);
    expect(to(lines, "d", "long_d")).toEqual(["ladder main", "rung a  | b      |  | c |  ( q )", "        | long_d |  | e |", ...lines.slice(3)]);
  });
  it("and back to the text it was", () => {
    const longer = to(lines, "a", "start_btn") as string[];
    expect(to(longer, "start_btn", "a")).toEqual(lines);
  });
});

describe("rename: what is refused", () => {
  const { r, source } = read(PROGRAM);
  const t = target(PROGRAM, "valve");
  it("a bad name, a name in use, the same name", () => {
    expect(newNameProblem(r, t, "")).toMatch(/Type the new name/);
    expect(newNameProblem(r, t, "valve")).toMatch(/already/);
    expect(newNameProblem(r, t, "2x")).toMatch(/not a valid name/);
    expect(newNameProblem(r, t, "Step_001")).toMatch(/reserved/);
    expect(newNameProblem(r, t, "THEN")).toMatch(/keyword/);
    expect(newNameProblem(r, t, "FILL")).toBe("`FILL` is already a step (line 17)");
    expect(newNameProblem(r, t, "seq")).toBe("`seq` is already a routine (line 14)");
    expect(newNameProblem(r, t, "go")).toBe("`go` is already a tag (line 16)");
    expect(newNameProblem(r, t, "Valve")).toBeUndefined();
    expect(newNameProblem(r, target(PROGRAM, "fill"), "step")).toMatch(/keyword/);
  });
  it("a capitalization only", () => {
    expect((to(PROGRAM, "valve", "Valve") as string[])[11]).toBe("  Lamp := Valve AND box.valve;");
  });
  it("away from a name: a member, a comment, a string, an address", () => {
    const at = (line: number, word: string, nth = 0) => {
      let col = -1;
      for (let i = 0; i <= nth; i++) col = PROGRAM[line - 1]!.indexOf(word, col + 1);
      return renameAt(r, source, line, col + 1);
    };
    for (const x of [at(12, "valve"), at(10, "valve"), at(5, "valve", 1), at(2, "valve")]) expect("problem" in x && x.problem).toMatch(/isn't the tag `valve`/);
    expect(at(5, "Local")).toHaveProperty("problem");
    // just after the name too
    expect(renameAt(r, source, 17, 10)).toMatchObject({ kind: "step", name: "fill" });
    expect(renameAt(r, source, 13, 1)).toHaveProperty("problem");
  });
  it("a file with errors, a storage bit `rising` makes, an element of another routine", () => {
    const bad = "st main\n  x := ;";
    expect(renameTarget(compile(bad), bad, "x")).toHaveProperty("problem", expect.stringMatching(/Fix the errors/));
    expect(to(["ladder main", "rung rising go  ( q )"], "go_ons", "z")).toMatch(/one-shot/);
    expect(to(["ladder main", "rung rising go  ( q )"], "go", "z")).toEqual(["ladder main", "rung rising z  ( q )"]);
    expect(to(["uses S", "st main", "  x := Step_017.DN;"], "Step_017", "z")).toMatch(/isn't a tag/);
  });
  it("notes: a pinned number, the main routine, a routine outside the file", () => {
    expect(target(["uses other", "sfc main", "init s3", "  JSR(other);", "-- go -> s3"], "s3").notes[0]).toMatch(/Step_003/);
    expect(target(PROGRAM, "main").notes[0]).toMatch(/names the program/);
    expect(target(["uses other", "st main", "  JSR(other);"], "other").notes[0]).toMatch(/isn't in the file/);
  });
});

describe("rename: tests", () => {
  it("the names in `test` blocks too, not the test's name", () => {
    const lines = [...PROGRAM, 'test "valve, fill"', "  set valve", "  set n = n + 1", "  expect fill AND valve within 2s // valve", "end"];
    const out = to(lines, "valve", "inlet") as string[];
    expect(out.slice(PROGRAM.length)).toEqual(['test "valve, fill"', "  set inlet", "  set n = n + 1", "  expect fill AND inlet within 2s // valve", "end"]);
    expect((to(lines, "fill", "pour") as string[]).at(-2)).toBe("  expect pour AND valve within 2s // valve");
    const r = compile(lines.join("\n"));
    expect(placesText(target(lines, "idle"), r.routines, r.program.tests)).toBe("3 places in main, seq");
    expect(placesText(target(lines, "fill"), r.routines, r.program.tests)).toMatch(/ in main, seq, the tests$/);
  });
});
