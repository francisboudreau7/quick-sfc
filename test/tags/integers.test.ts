/**
 * Phase 6a-1: SINT, INT, LINT besides DINT. Declared with a value in range, kept by the tag
 * analysis, exported with their own DataType, imported back, simulated with their width (wrap +
 * a note in the trace, as the controller).
 */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { Simulator } from "../../src/sim/index.js";
import { integerValue, wrapInteger } from "../../src/model/types.js";

const src = (...lines: string[]) => [...lines, ""].join("\n");
const diags = (...lines: string[]) => compile(src(...lines), { fileName: "t.qsfc" }).diagnostics.map((d) => `${d.code} ${d.message}`);

describe("integer types: ranges", () => {
  it("integerValue: whole numbers in range only", () => {
    expect([integerValue("SINT", "127"), integerValue("SINT", "128"), integerValue("SINT", "-128")]).toEqual([127, undefined, -128]);
    expect([integerValue("INT", "32767"), integerValue("INT", "-32769"), integerValue("INT", "1.5")]).toEqual([32767, undefined, undefined]);
    expect(integerValue("LINT", "9007199254740991")).toBe(9007199254740991);
    expect(integerValue("LINT", "9223372036854775808")).toBeUndefined();
  });

  it("wrapInteger: as the controller (two's complement); a REAL rounds, a half to the even one", () => {
    expect(wrapInteger("INT", 32768)).toEqual({ value: -32768, overflow: true });
    expect(wrapInteger("SINT", -129)).toEqual({ value: 127, overflow: true });
    expect(wrapInteger("DINT", 2147483648)).toEqual({ value: -2147483648, overflow: true });
    expect([12.9, -12.9, 12.4, 2.5, 3.5, -2.5, -3.5].map((v) => wrapInteger("INT", v).value)).toEqual([13, -13, 12, 2, 4, -2, -4]);
  });
});

describe("integer types: tag lines", () => {
  it("a value in range is kept; out of range is E417 with the range", () => {
    expect(diags("tag a : SINT = -5", "tag b : INT = 32767", "tag c : LINT = 5000000000", "init idle", "  a := b + c;", "-- go -> idle")).toEqual([]);
    expect(diags("tag b : INT = 40000", "init idle", "  b := 1;", "-- go -> idle")).toEqual([
      "E417 `40000` is not a INT value: a whole number from -32768 to 32767",
    ]);
    expect(diags("tag a : SINT = 1.5", "init idle", "  a := 1;", "-- go -> idle")[0]).toMatch(/^E417 `1\.5` is not a SINT value/);
  });

  it("the tag analysis keeps the declared width; a REAL use is E404; inference still gives DINT", () => {
    const r = compile(src("tag n : INT", "init idle", "  n := n + 1;", "  m := m + 1;", "-- go -> idle"), { fileName: "t.qsfc" });
    expect(r.tags.find((t) => t.name === "n")?.type).toBe("INT");
    expect(r.tags.find((t) => t.name === "m")?.type).toBe("DINT");
    expect(diags("tag n : SINT", "init idle", "  n := 1.5;", "-- go -> idle")[0]).toMatch(/^E404 `n` is used as REAL/);
  });
});

describe("integer types: export and import", () => {
  const chart = src('tag a : SINT = -5 "small"', "tag b : INT = 300", "tag c : LINT = 5000000000", "init idle", "  a := 1;", "  b := 2;", "  c := 3;", "-- go -> idle");

  it("exported with their own DataType, in DINT's shape", () => {
    const text = exportL5X(chart, { fileName: "t.qsfc" }).text!;
    expect(text).toContain('<Tag Name="a" TagType="Base" DataType="SINT" Radix="Decimal"');
    expect(text).toContain('<DataValue DataType="SINT" Radix="Decimal" Value="-5"/>');
    expect(text).toContain('<DataValue DataType="INT" Radix="Decimal" Value="300"/>');
    expect(text).toContain('<DataValue DataType="LINT" Radix="Decimal" Value="5000000000"/>');
  });

  it("imported back as the same tag lines", () => {
    const text = exportL5X(chart, { fileName: "t.qsfc" }).text!;
    const back = importL5X(text).source;
    expect(back).toContain('tag a : SINT = -5 "small"');
    expect(back).toContain("tag b : INT = 300");
    expect(back).toContain("tag c : LINT = 5000000000");
    expect(compile(back, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });
});

describe("integer types: simulation", () => {
  const sim = (...lines: string[]) => new Simulator(compile(src(...lines), { fileName: "t.qsfc" }));
  const value = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;

  it("an INT counting past 32767 wraps to -32768, with one note in the trace", () => {
    const s = sim("tag n : INT = 32766", "st main", "  n := n + 1;");
    s.scan();
    expect(value(s, "n")).toBe(32767);
    s.scan();
    expect(value(s, "n")).toBe(-32768);
    s.scan();
    expect(value(s, "n")).toBe(-32767);
    const notes = s.trace.filter((e) => e.kind === "note" && e.text.includes("doesn't fit"));
    expect(notes.map((e) => e.text)).toEqual(["n: 32768 doesn't fit a INT (-32768 to 32767); it wrapped, as in the controller (which sets its overflow flag, a minor fault)"]);
  });

  it("a SINT set by hand wraps; a ladder MOV of a REAL into an INT rounds (Logix)", () => {
    const s = sim("tag small : SINT", "tag i : INT", "tag r : REAL", "ladder main", "rung go  [MOV r i]", "rung small > 0  ( lamp )");
    s.setTag("small", 200);
    expect(value(s, "small")).toBe(-56);
    s.setTag("r", 7.8);
    s.setTag("go", true);
    s.scan();
    expect(value(s, "i")).toBe(8);
  });

  it("INT / INT is an integer division, as DINT / DINT", () => {
    const s = sim("tag a : INT = 7", "tag q : INT", "st main", "  q := a / 2;");
    s.scan();
    expect(value(s, "q")).toBe(3);
  });
});

describe("integers in REAL math (Logix converts)", () => {
  const ok = (...lines: string[]): string[] => diags(...lines).filter((d) => d.startsWith("E404"));
  it("a declared integer in REAL math, written a REAL expression or tag, compared with a decimal: no E404", () => {
    expect(ok("tag r : DINT", "tag s : REAL", "tag v : REAL", "init idle", "  v := r * s / 27648.0;", "-- go -> idle")).toEqual([]);
    expect(ok("tag n : DINT", "tag x : REAL", "init idle", "  n := x * 2.5;", "  n := x;", "-- go -> idle")).toEqual([]);
    expect(ok("tag k : INT", "init idle", "-- k > 2.5 -> idle")).toEqual([]);
  });
  it("a decimal literal written to an integer is still E404; so is an undeclared tag of an integer's group", () => {
    expect(ok("tag n : DINT", "init idle", "  n := 1.5;", "-- go -> idle")[0]).toMatch(/^E404 `n` is used as REAL/);
    expect(ok("tag n : DINT", "init idle", "  v := n;", "  v := 2.5;", "-- go -> idle")[0]).toMatch(/^E404 `v` is used as REAL/);
  });
});


describe("unsigned integers: USINT, UINT, UDINT, ULINT (Logix v32)", () => {
  it("their range; exported with their DataType; wrap in the simulation", () => {
    expect(diags("tag u : USINT = 300", "init idle", "  u := 1;", "-- go -> idle")[0]).toMatch(/^E417 `300` is not a USINT value: a whole number from 0 to 255/);
    expect(diags("tag u : UINT = -1", "init idle", "  u := 1;", "-- go -> idle")[0]).toMatch(/^E417/);
    const ok = src("tag u : USINT = 255", "tag w : UDINT = 4000000000", "init idle", "  u := u + 1;", "  w := w + 1;", "-- go -> idle");
    expect(exportL5X(ok, { fileName: "t.qsfc" }).text).toContain('<DataValue DataType="UDINT" Radix="Decimal" Value="4000000000"/>');
    const s = new Simulator(compile(ok, { fileName: "t.qsfc" }));
    s.scan();
    expect([s.valueOf("u")?.value, s.valueOf("w")?.value]).toEqual([0, 4000000001]);
    s.scan();
    expect(s.valueOf("u")?.value).toBe(1);
  });
});
