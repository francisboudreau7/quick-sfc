/**
 * The ST syntax check (Phase 6c, 2026-12-14; src/st/parse.ts read by the tag analysis): E423 a block
 * never closed or a closer with nothing to close, E424 a construct missing a keyword, E425 an
 * expression that can't be read. Only where the token checks (E406, E407, E420, E422) are clean.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";

const syntax = (...lines: string[]) =>
  compile([...lines, ""].join("\n"), { fileName: "t.qsfc" })
    .diagnostics.filter((d) => /^E42[3-6]$/.test(d.code))
    .map((d) => `${d.span.line}:${d.span.col} ${d.code} ${d.message}`);
const st = (...body: string[]) => syntax("tag x : DINT", "tag y : DINT", "tag n : DINT", "st main", ...body.map((l) => `  ${l}`));

describe("E423: blocks", () => {
  it("a block never closed", () => {
    expect(st("IF x > 1 THEN", "  y := 1;")).toEqual(["5:3 E423 `IF` is never closed: add `END_IF;` after its statements"]);
    expect(st("FOR n := 1 TO 3 DO", "  x := n;")).toEqual(["5:3 E423 `FOR` is never closed: add `END_FOR;` after its statements"]);
    expect(st("CASE x OF", "  1: y := 1;")).toEqual(["5:3 E423 `CASE` is never closed: add `END_CASE;` after its statements"]);
  });

  it("an inner block never closed, inside an outer one that is: the inner one is named", () => {
    expect(st("FOR n := 1 TO 3 DO", "  IF x > 1 THEN", "    y := 1;", "END_FOR;")).toEqual(["6:5 E423 `IF` is never closed: add `END_IF;` after its statements"]);
  });

  it("a closer with nothing to close", () => {
    expect(st("x := 1;", "END_IF;")).toEqual(["6:3 E423 `END_IF` has no `IF` to close"]);
    expect(st("WHILE x < 3 DO x := x + 1; END_WHILE;", "END_WHILE;")).toEqual(["6:3 E423 `END_WHILE` has no `WHILE` to close"]);
  });
});

describe("E424: keywords", () => {
  it("THEN, DO, OF, TO, UNTIL missing", () => {
    expect(st("IF x > 1", "  y := 1;", "END_IF;")).toEqual(["5:3 E424 `IF` needs `THEN` after its condition"]);
    expect(st("WHILE x < 3", "  x := x + 1;", "END_WHILE;")).toEqual(["5:3 E424 `WHILE` needs `DO` after its condition"]);
    expect(st("CASE x", "  1: y := 1;", "END_CASE;")).toEqual(["5:3 E424 `CASE` needs `OF` after its value: `CASE state OF`"]);
    expect(st("FOR n := 1 DO x := n; END_FOR;")).toEqual(["5:3 E424 `FOR` needs `TO` and the last value"]);
    expect(st("REPEAT x := x + 1; END_REPEAT;")).toEqual(["5:3 E424 `REPEAT` needs `UNTIL` and a condition before `END_REPEAT`"]);
  });

  it("a word out of place", () => {
    expect(st("x := 1;", "ELSE", "y := 2;")).toEqual(["6:3 E424 `ELSE` is out of place: it belongs to an `IF` or a `CASE`"]);
  });
});

describe("E425: expressions", () => {
  it("a value missing, an operator missing, something unexpected", () => {
    expect(st("x := y +;")).toEqual(["5:10 E425 `+` needs a value after it"]);
    expect(st("x := ;")).toEqual(["5:5 E425 `:=` needs a value: `x := 5;`"]);
    expect(st("IF x y THEN n := 1; END_IF;")).toEqual(["5:8 E425 `x y`: an operator is missing between `x` and `y`"]);
    expect(st("x := y * / 2;")).toEqual(["5:12 E425 unexpected `/`"]);
    expect(st("IF THEN n := 1; END_IF;")).toEqual(["5:3 E425 `IF` needs a condition: `IF level > 80 THEN`"]);
  });

  it("several in one routine, each reported", () => {
    expect(st("x := y +;", "n := ;")).toEqual(["5:10 E425 `+` needs a value after it", "6:5 E425 `:=` needs a value: `n := 5;`"]);
  });

  it("in a transition's condition", () => {
    expect(syntax("tag a : BOOL", "tag b : BOOL", "init idle", "-- a b -> idle")).toEqual(["4:6 E425 `a b`: an operator is missing between `a` and `b`"]);
  });

  it("a label before a statement (ST has none)", () => {
    expect(syntax("tag x : DINT", "init idle", "  N: x := 1;", "-- go -> idle")).toEqual(["3:3 E425 `N:` can't start a statement: write the qualifier `N` on its own line, with the action's ST below it"]);
  });
});

describe("E426: functions", () => {
  it("a function Logix ST doesn't have, with what to write instead", () => {
    expect(st("x := MAX(x, y);")).toEqual([
      "5:8 E426 `MAX` is not a function of Logix ST: write it with an IF (functions: ABS, ACOS, ASIN, ATAN, COS, DEG, LN, LOG, RAD, SIN, SQRT, TAN, TRUNC)",
    ]);
    expect(st("x := FOO(y);")[0]).toMatch(/^5:8 E426 `FOO` is not a function of Logix ST \(functions: ABS/);
  });

  it("one value, nested calls, in a condition, in an index", () => {
    expect(st("x := ABS(x, y);")).toEqual(["5:8 E426 `ABS` takes one value, not 2"]);
    expect(st("x := ABS(SQRT());")).toEqual(["5:12 E426 `SQRT` takes one value, not 0"]);
    expect(syntax("tag a : REAL", "init idle", "-- EXP(a) > 1 -> idle")).toEqual([
      "3:4 E426 `EXP` is not a function of Logix ST: write it with `**` (functions: ABS, ACOS, ASIN, ATAN, COS, DEG, LN, LOG, RAD, SIN, SQRT, TAN, TRUNC)",
    ]);
  });

  it("a ladder box may use the CPT names (SQR, TRN…); ST may not", () => {
    expect(syntax("tag r : REAL", "ladder main", "rung | go | [r := SQR(r) + TRN(r)]")).toEqual([]);
    expect(st("x := TRN(x);")[0]).toMatch(/^5:8 E426 `TRN` is not a function of Logix ST/);
  });
});

describe("no syntax error on valid ST", () => {
  it("functions, I/O addresses, bits by number, CASE labels, loops, instructions, sugar", () => {
    expect(
      syntax(
        "tag x : DINT",
        "tag r : REAL",
        "tag w : DINT",
        "tag t1 : TIMER",
        "st main",
        "  r := ABS(r - 5.0) + SQRT(r) * SIN(RAD(45.0));",
        "  Local:2:O.Data.3 := Local:1:I.Data.0 AND NOT w.4;",
        "  w.0 := 1;",
        "  CASE x OF 1, 2: x := 3; 4..9: x := 0; ELSE x := 1; END_CASE;",
        "  FOR x := 1 TO 10 BY 2 DO IF x = 5 THEN EXIT; END_IF; END_FOR;",
        "  REPEAT x := x - 1; UNTIL x <= 0 END_REPEAT;",
        "  TONR(t1);",
        "  t1.PRE := 16#FF + 2#1010;",
        "  call seq;",
        "",
        "sfc seq",
        "init idle",
        "  on lamp",
        "-- go AND after 2s",
        "step run",
        "  x [:=] x + 1;",
        "-- run.done OR x > 3 -> idle",
      ),
    ).toEqual([]);
  });

  it("nothing more when a token check already reported the unit", () => {
    expect(st("x := (y + 1;")).toEqual([]);
    expect(st("IF x == 1 THEN y := 1; END_IF;")).toEqual([]);
  });
});

describe("a function's result type (tag analysis)", () => {
  it("SIN gives a REAL and makes its angle a REAL; ABS keeps the type; TRUNC gives a whole number", () => {
    const tags = compile(["tag d : DINT", "st main", "  s := SIN(angle);", "  n := ABS(d);", "  k := TRUNC(s);", "  m := ABS(s);", ""].join("\n"), { fileName: "t.qsfc" }).tags;
    const type = (n: string) => tags.find((t) => t.name === n)?.type;
    expect([type("s"), type("angle"), type("n"), type("k"), type("m")]).toEqual(["REAL", "REAL", "DINT", "DINT", "REAL"]);
  });
});
