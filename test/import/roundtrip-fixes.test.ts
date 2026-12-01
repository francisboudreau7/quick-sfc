/**
 * Fixes found by the import → export round trip of LogixLibraries' programs (2026-12-01): AOI call
 * spelling, values in another radix, BOOL arrays inside structures, Studio v35's String data,
 * LREAL, structure members that are bits of another member, string defaults of AOI local tags.
 */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { decodeRadix } from "../../src/model/types.js";
import { Simulator } from "../../src/sim/index.js";

const src = (...lines: string[]) => [...lines, ""].join("\n");
const errors = (text: string) => compile(text, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

describe("round-trip fixes", () => {
  it("an AOI call in a rung keeps its spelling", () => {
    const text = src("aoi Dvc_Lamp", "  in On : BOOL", "  ladder Logic", "  rung On ( EnableOut )", "end", "tag d : Dvc_Lamp", "ladder main", "rung [Dvc_Lamp d]");
    expect(exportL5X(text, { fileName: "t.qsfc" }).text).toContain("<![CDATA[Dvc_Lamp(d);]]>");
  });

  it("values in another radix are read in the type's width", () => {
    expect(decodeRadix("16#ffff_0000", "DINT")).toBe("-65536");
    expect(decodeRadix("16#ff00", "INT")).toBe("-256");
    expect(decodeRadix("16#ff00", "UINT")).toBe("65280");
    expect(decodeRadix("2#0000_0101", "SINT")).toBe("5");
    expect(decodeRadix("8#17", "DINT")).toBe("15");
    expect(decodeRadix("2.5", "REAL")).toBe("2.5");
  });

  it("a BOOL array inside a structure is one value per element", () => {
    const text = src("type Coils", "  c : ARRAY[0..31] OF BOOL", "end", "tag k : Coils", "  c[1] = 1", "st main", "  k.c[0] := TRUE;");
    expect(errors(text)).toEqual([]);
    expect(exportL5X(text, { fileName: "t.qsfc" }).text).toContain(`<![CDATA[[[2#0,2#1,${Array(30).fill("2#0").join(",")}]]]]>`);
  });

  it("Studio v35's <Data Format=\"String\"> value of a string tag is read", () => {
    const xml = exportL5X(src("type STR_8 : STRING[8]", "tag s : STR_8 = 'abc'", "st main", "  s := s;"), { fileName: "t.qsfc" }).text!
      .replace(/(<Tag Name="s"[^>]*>)[^]*?(<\/Tag>)/, `$1\r\n<Data Format="L5K">\r\n<![CDATA[[3,'abc$00$00$00$00$00']]]>\r\n</Data>\r\n<Data Format="String" Length="3">\r\n<![CDATA['abc']]>\r\n</Data>\r\n$2`);
    expect(importL5X(xml).source).toContain("tag s : STR_8 = 'abc'");
  });

  it("LREAL: declared, exported with 16 decimals, imported back", () => {
    const text = src("tag x : LREAL = 1.5", "st main", "  x := x * 2.0;");
    expect(errors(text)).toEqual([]);
    const xml = exportL5X(text, { fileName: "t.qsfc" }).text!;
    expect(xml).toContain("<![CDATA[1.5000000000000000e+000]]>");
    expect(xml).toContain('<DataValue DataType="LREAL" Radix="Float" Value="1.5"/>');
    expect(importL5X(xml).source).toContain("tag x : LREAL = 1.5");
  });

  it("a structure member that is a bit of another member: `Enabled : BOOL alias Status.0`", () => {
    const text = src("type Param", "  Status : DINT", "  Enabled : BOOL alias Status.0", "  Name : DINT", "end", "tag p : Param", "  Status = 5", "st main", "  p.Enabled := TRUE;");
    expect(errors(text)).toEqual([]);
    const xml = exportL5X(text, { fileName: "t.qsfc" }).text!;
    expect(xml).toContain('<Member Name="Enabled" DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="Status" BitNumber="0" ExternalAccess="Read/Write"/>');
    expect(xml).toContain("<![CDATA[[5,0]]]>"); // no hidden SINT: Status, Name
    expect(xml).toContain('<DataValueMember Name="Enabled" DataType="BOOL" Value="1"/>');
    const back = importL5X(xml);
    expect(back.errors).toBe(0);
    expect(back.source).toMatch(/\n  Enabled : BOOL alias Status\.0\n/);
    expect(back.source).not.toContain("  Enabled = ");
    const s = new Simulator(compile(text, { fileName: "t.qsfc" }));
    s.setTag("p.Status", 4);
    s.scan();
    expect([s.valueOf("p.Enabled")?.value, s.valueOf("p.Status")?.value]).toEqual([true, 5]);
  });

  it("an AOI local tag of a string type takes a default", () => {
    const text = src("type STR_4 : STRING[4]", "aoi Fmt", "  out Sep : DINT", "  local Dot : STR_4 = '.'", "  st Logic", "    Sep := Dot.LEN;", "end", "tag f : Fmt", "st main", "  Fmt(f);");
    expect(errors(text)).toEqual([]);
    expect(exportL5X(text, { fileName: "t.qsfc" }).text).toContain("<![CDATA[[1,'.$00$00$00']]]>");
  });
});
