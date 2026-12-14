/**
 * Logix's ST timers, counter and one-shots (Phase 6c, decided 2026-12-14): FBD_TIMER,
 * FBD_COUNTER, FBD_ONESHOT tags, their preset on the tag line, TONR / TOFR / RTOR / CTUD / OSRI /
 * OSFI checked (E403), exported as Studio writes them, imported back.
 */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";

const CHART = ["sfc seq", "init idle", "-- go", "step b", "-- go -> idle", ""];
const errors = (...lines: string[]): string[] =>
  compile([...lines, ...CHART].join("\n"), { fileName: "t.qsfc" })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => `${d.span.line}:${d.span.col} ${d.code} ${d.message}`);

describe("FBD tags and their instructions", () => {
  it("the Logix form, with the preset on the tag line or in the code", () => {
    expect(errors("tag t : FBD_TIMER 2s", "tag c : FBD_COUNTER = 10", "tag o : FBD_ONESHOT", "st main", "  t.TimerEnable := go;", "  TONR(t);", "  c.CUEnable := t.DN;", "  CTUD(c);", "  o.InputBit := c.DN;", "  OSRI(o);", "  c.PRE := 12;")).toEqual([]);
    const t = compile(["tag t : FBD_TIMER 2s", "st main", "  TONR(t);", ...CHART].join("\n"), { fileName: "t.qsfc" }).tags.find((x) => x.name === "t");
    expect(t?.values).toEqual([expect.objectContaining({ path: "PRE", value: 2000 })]);
  });

  it("E403: the wrong structure, an undeclared tag, an array, not one argument", () => {
    expect(errors("tag c : FBD_COUNTER", "st main", "  TONR(c);", "  OSFI(u);", "  CTUD(c, 5);")).toEqual([
      "3:8 E403 `TONR` works on an FBD_TIMER: `c` is of type FBD_COUNTER",
      "4:8 E403 `OSFI` works on an FBD_ONESHOT: `u` is not declared as one; declare `tag u : FBD_ONESHOT`",
      "5:3 E403 `CTUD` takes one argument, its FBD_COUNTER tag (its inputs are set before the call: `c.CUEnable := up;`); this call gives 2",
    ]);
    expect(errors("type M", "  tm : FBD_TIMER", "end", "tag m : ARRAY[0..2] OF M", "tag i : DINT", "st main", "  TONR(m[i].tm);", "  RTOR(m);")).toEqual([
      "8:8 E403 `RTOR` works on an FBD_TIMER: `m` is an array",
    ]);
  });

  it("a member it doesn't have", () => {
    expect(errors("tag t : FBD_TIMER", "st main", "  TONR(t);", "  x := t.Done;")[0]).toMatch(/`FBD_TIMER` has no member `Done`/);
  });

  it("export: Studio's data, no <DataType> for them; an FBD_COUNTER without L5K", () => {
    const x = exportL5X(["tag t : FBD_TIMER 2s", "tag c : FBD_COUNTER = 10", "st main", "  TONR(t);", "  CTUD(c);", ...CHART].join("\n"), { fileName: "t.qsfc" }).text!;
    expect(x).not.toMatch(/<DataType Name="FBD_/);
    expect(x).toContain("<![CDATA[[1,0,2000,0,0,0,0,0,0,4,0,0]]]>");
    expect(x).toContain('<DataValueMember Name="Status" DataType="DINT" Radix="Hex" Value="16#0000_0000"/>');
    const counter = x.slice(x.indexOf('<Tag Name="c"'), x.indexOf("</Tag>", x.indexOf('<Tag Name="c"')));
    expect(counter).not.toContain('Format="L5K"');
    expect(counter).toContain('<DataValueMember Name="PRE" DataType="DINT" Radix="Decimal" Value="10"/>');
  });

  it("a structure holding one: a member as Studio writes it, no dependency on it", () => {
    const x = exportL5X(["type M", "  tm : FBD_TIMER", "end", "tag m : M", "st main", "  TONR(m.tm);", ...CHART].join("\n"), { fileName: "t.qsfc" }).text!;
    expect(x).toContain('<Member Name="tm" DataType="FBD_TIMER" Dimension="0" Radix="NullType" Hidden="false" ExternalAccess="Read/Write"/>');
    expect(x).not.toContain('Name="FBD_TIMER"/>');
  });

  it("import: the preset back on the tag line, the controller's state left out", () => {
    const src = ["tag t : FBD_TIMER 2s", "tag c : FBD_COUNTER = 10", "tag o : FBD_ONESHOT", "st main", "  TONR(t);", "  CTUD(c);", "  OSRI(o);", ...CHART].join("\n");
    const back = importL5X(exportL5X(src, { fileName: "t.qsfc" }).text!).source;
    expect(back).toContain("tag t : FBD_TIMER 2s");
    expect(back).toContain("tag c : FBD_COUNTER = 10");
    expect(back).toMatch(/tag o +: FBD_ONESHOT\n/);
    expect(back).not.toMatch(/EnableIn = 1|type FBD_/);
  });
});
