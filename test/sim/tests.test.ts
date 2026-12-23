/** `test` blocks (SPEC §7.8): parsing, warnings, and the run. */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";
import { runAllTests, runTest, timeText, type TestResult } from "../../src/sim/tests.js";

const TANK = ["tag level : DINT", "tag counts : ARRAY[0..2] OF DINT", "tag recipe : STRING", "sfc tank", "init idle", "-- start_btn", "step fill 5s", "  on valve", "-- level > 75", "step drain", "  on pump", "  P", "  counts[1] := counts[1] + 1;", "-- level < 5 -> idle", ""];
const AT = TANK.length + 1;
const file = (body: string[], program = TANK) => compile([...program, 'test "t"', ...body.map((l) => `  ${l}`), "end"].join("\n"), { fileName: "t.qsfc" });
const run = (body: string[], program = TANK): TestResult => {
  const r = file(body, program);
  expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return runAllTests(r)[0]!;
};
const message = (body: string[], program = TANK): string => run(body, program).failure?.message ?? "passed";
const warnings = (body: string[]): string[] => file(body).diagnostics.filter((d) => /^W9/.test(d.code)).map((d) => `${d.code} ${d.span.line - AT} ${d.message}`);

describe("test blocks: the run", () => {
  it("the agreed example: a step's outputs are there on the line after `expect step`", () => {
    const body = ["expect idle", "pulse start_btn", "expect fill within 1s   // now filling", "expect valve", "set level = 80;", "expect drain within 2s", "expect NOT valve AND pump", "set level = 0", "expect idle within 1s", "expect counts[1] = 1 AND NOT pump"];
    expect(message(body)).toBe("passed");
  });

  it("a failure: the line, the values, the active step, and how late it came", () => {
    const f = run(["pulse start_btn", "expect fill", "expect fill.done within 2s", "wait 1s"]);
    expect(f).toMatchObject({ ok: false, failure: { line: AT + 3 } });
    expect(f.failure!.message).toBe("`fill.done` was not true within 2s: fill.done = 0; active: fill");
    expect(message(["pulse start_btn", "expect fill", "expect fill.done within 4500ms"])).toMatch(/It became true \d00ms later$/);
    expect(message(["expect drain AND level > 3"])).toBe("`drain AND level > 3` was not true: drain is not active, level = 0; active: idle");
  });

  it("each test starts the program again", () => {
    const t = (n: string) => [`test "${n}"`, "  expect idle AND level = 0", "  set level = 9", "  pulse start_btn", "  expect fill within 1s", "end"];
    const r = compile([...TANK, ...t("a"), "", ...t("b")].join("\n"));
    expect(runAllTests(r).map((x) => [x.name, x.ok])).toEqual([["a", true], ["b", true]]);
  });

  it("set: together at the next scan, the same tag one scan apart; pulse twice is two edges", () => {
    const p = ["ladder main", "rung a b  ( both )", "rung rising a  [n := n + 1]"];
    expect(message(["set a", "set b", "expect both"], p)).toBe("passed");
    expect(message(["pulse a", "pulse a", "pulse a", "expect n = 3"], p)).toBe("passed");
    expect(message(["set a", "set a = 0", "set a = TRUE", "expect n = 2 AND a"], p)).toBe("passed");
  });

  it("values: elements, texts, expressions", () => {
    expect(message(["set counts[2] = 4 + 3", "set level = counts[2] * 2", "expect level = 14 AND counts[2] = 7"])).toBe("passed");
    expect(message(["set recipe = 'Batch A'", "expect recipe = 'Batch A' AND recipe.LEN = 7"])).toBe("passed");
    expect(message(["set recipe = 5"])).toMatch(/holds a text/);
    expect(message(["set level = 'x'"])).toMatch(/isn't a STRING/);
  });

  it("wait runs that long, in whole scans", () => {
    expect(run(["wait 1s"]).ms).toBe(1000);
    expect(run(["wait 1s", "wait 250ms"]).ms).toBe(1300);
  });

  it("said by the run: members, indexes, types", () => {
    expect(message(["expect fill.zz"])).toBe("`fill.zz` isn't a tag, a step or a member of one");
    expect(message(["expect counts[7] = 0"])).toMatch(/counts\[7\]` isn't a tag/);
    expect(message(["expect level"])).toMatch(/compare it, e\.g\. `level = 0`/);
    expect(message(["pulse level"])).toMatch(/is a DINT: only a BOOL can be pulsed/);
    expect(message(["set counts = 1"])).toMatch(/can't be set/);
    expect(message(["pulse level.3"])).toMatch(/only a BOOL can be pulsed/);
  });

  it("the run pauses often, and leaves the simulation where the test stopped", () => {
    const r = file(["pulse start_btn", "wait 60s", "expect drain"]);
    const sim = new Simulator(r);
    let pauses = 0;
    const g = runTest(sim, r.program.tests![0]!, false);
    while (!g.next().done) pauses++;
    expect(pauses).toBeGreaterThan(10);
    expect(sim.time).toBe(60000);
    expect(sim.stepList().find((s) => s.active)!.name).toBe("fill");
  });

  it("timeText", () => expect([300, 1000, 5100, 120000, 7200000].map(timeText)).toEqual(["300ms", "1s", "5.1s", "2m", "2h"]));
});

describe("test blocks: warnings, never errors", () => {
  it("lines that can't be read", () => {
    expect(warnings(["wait 5"])).toEqual(["W900 1 `5` has no unit: write `5s` or `5ms`"]);
    expect(warnings(["valve := 1;", "set a, b", "pulse start_btn 5", "expect", "set", "expect valve within", "expect valve within 5"]).map((w) => w.slice(0, 6))).toEqual(["W900 1", "W900 2", "W900 3", "W900 4", "W900 5", "W900 6", "W900 7"]);
    expect(warnings(["expect valve AND"])[0]).toMatch(/^W900 1 `valve AND` can't be read: /);
    expect(warnings(["expect after 5s"])[0]).toMatch(/belongs to a transition/);
    expect(run(["expect idle", "wait 5"]).failure).toMatchObject({ line: AT + 2 });
  });

  it("names", () => {
    expect(warnings(["expect fil", "set nope", "set fill", "set level = lvl"])).toEqual(["W901 1 `fil` is neither a tag nor a step of the program", "W901 2 `nope` is neither a tag nor a step of the program", "W901 3 `fill` is a step: a test can't set it", "W901 4 `lvl` is neither a tag nor a step of the program"]);
    const d = file(["expect fil"]).diagnostics.find((x) => x.code === "W901")!;
    expect(d.hint).toBe("did you mean `fill`?");
    expect(d.span).toMatchObject({ col: 10, endCol: 13 });
  });

  it("no `end`: closed by the next routine, which is read", () => {
    const r = compile(["st main", "  call q;", 'test "a"', "  expect x", "sfc q", "init i", "-- x -> i", 'test "b', "end", 'test "c" z', "end", 'test "c"', "end q"].join("\n"));
    expect(r.routines.map((x) => `${x.name} ${x.lines.from}-${x.lines.to}`)).toEqual(["main 1-2", "q 5-7"]);
    expect(r.diagnostics.map((d) => `${d.code} ${d.span.line}`)).toEqual(["W900 3", "W900 8", "W900 10", "W900 12", "W900 13"]);
  });

  it("a tag or a step may be named `test`, `set`, `wait`", () => {
    const r = compile(["st main", "  test := wait;", "  call q;", "", "sfc q", "init test1", "-- set", "step expect", "  test2 := 1;", "-- pulse -> test1"].join("\n"));
    expect(r.diagnostics).toEqual([]);
    expect(r.program.tests).toBeUndefined();
  });
});

describe("test blocks are not exported", () => {
  const options = { fileName: "t.qsfc", exportDate: new Date(0) };
  for (const [kind, routine] of [["sfc", TANK], ["st", ["st main", "  a := b;"]], ["ladder", ["ladder main", "rung | a |  ( m )", "     | b |"]]] as const) {
    it(`after a ${kind} routine: the same L5X`, () => {
      const text = routine.join("\n");
      const block = ['test "t"', "  set b", "  expect zz", "  oops", "end"].join("\n");
      expect(exportL5X(`${text}\n${block}`, options).text).toBe(exportL5X(text, options).text);
      expect(exportL5X(text, options).text).toBeDefined();
    });
  }
});
