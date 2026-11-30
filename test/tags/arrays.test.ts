/**
 * Phase 6a-3: arrays, one dimension, in the IEC form decided 2026-11-30 (`ARRAY[0..9] OF REAL`),
 * with element values on the lines below (`  [3] = 2.5`). Parsed, checked, exported as Studio
 * writes a DINT array, imported back, simulated (each element a tag; a variable index).
 */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { Simulator } from "../../src/sim/index.js";

const src = (...lines: string[]) => [...lines, ""].join("\n");
const diags = (...lines: string[]) => compile(src(...lines), { fileName: "t.qsfc" }).diagnostics.map((d) => `${d.code} ${d.message}`);
const errors = (...lines: string[]) => diags(...lines).filter((d) => d.startsWith("E"));

describe("array tag lines", () => {
  it("ARRAY[0..N] OF T with values below; the tag table holds its size and values", () => {
    const r = compile(src("tag levels : ARRAY[0..4] OF REAL \"tank levels\"", "  [1] = 2.5", "  [4] = 7", "st main", "  levels[0] := 1.0;"), { fileName: "t.qsfc" });
    expect(r.diagnostics).toEqual([]);
    expect(r.tags.find((t) => t.name === "levels")).toMatchObject({ type: "REAL", dims: 5, elements: [{ index: 1, value: 2.5 }, { index: 4, value: 7 }], description: "tank levels" });
  });

  it("E409 for a bad array type: first index not 0, two dimensions, BOOL not a multiple of 32, unknown element type", () => {
    expect(errors("tag a : ARRAY[1..10] OF DINT", "st m", "  a[1] := 1;")[0]).toBe("E409 Logix arrays start at 0: write `ARRAY[0..9] OF DINT`");
    expect(errors("tag a : ARRAY[0..3, 0..2] OF DINT", "st m", "  x := 1;")[0]).toMatch(/^E409 one dimension for now/);
    expect(errors("tag a : ARRAY[0..9] OF BOOL", "st m", "  a[1] := 1;")[0]).toBe("E409 a BOOL array holds a multiple of 32 elements in Logix: `ARRAY[0..31] OF BOOL`");
    expect(errors("tag a : ARRAY[0..9] OF WORD", "st m", "  x := 1;")[0]).toMatch(/^E409 unknown element type `WORD`/);
    expect(errors("tag a : ARRAY 0..9 OF DINT", "st m", "  x := 1;")[0]).toMatch(/^E409 write an array as `ARRAY\[0\.\.9\] OF REAL`/);
  });

  it("E417 for a bad value line: outside, wrong type, twice, a value on the tag line", () => {
    expect(errors("tag a : ARRAY[0..2] OF DINT", "  [3] = 1", "st m", "  a[0] := 1;")[0]).toBe("E417 `[3]` is outside `a`: its indexes go from 0 to 2");
    expect(errors("tag a : ARRAY[0..2] OF DINT", "  [1] = 1.5", "st m", "  a[0] := 1;")[0]).toMatch(/^E417 `1\.5` is not a DINT value/);
    expect(errors("tag a : ARRAY[0..2] OF DINT", "  [1] = 1", "  [1] = 2", "st m", "  a[0] := 1;")[0]).toBe("E417 `a[1]` has a value already");
    expect(errors("tag a : ARRAY[0..2] OF DINT = 5", "st m", "  a[0] := 1;")[0]).toMatch(/^E417 an array's values go on the lines below/);
  });

  it("value lines end at the next line that isn't one; a later `[` line is not a value", () => {
    const r = compile(src("tag a : ARRAY[0..2] OF DINT", "  [1] = 4", "", "  // a comment", "  [2] = 5", "st m", "  a[0] := 1;"), { fileName: "t.qsfc" });
    expect(r.tags.find((t) => t.name === "a")?.elements).toEqual([{ index: 1, value: 4 }, { index: 2, value: 5 }]);
  });
});

describe("array elements in the code", () => {
  it("a[i] is a use of the array with the element's type; errors for an index outside, two indexes, the whole array", () => {
    expect(errors("tag a : ARRAY[0..2] OF REAL", "st m", "  i := 1;", "  a[i] := a[0] + 1.5;")).toEqual([]);
    expect(errors("tag a : ARRAY[0..2] OF DINT", "st m", "  x := a[3];")[0]).toBe("E403 `a[3]` is outside `a`: its indexes go from 0 to 2");
    expect(errors("tag a : ARRAY[0..2] OF DINT", "st m", "  x := a[1, 2];")[0]).toBe("E403 `a[1, 2]`: `a` has one dimension, so one index: `a[i]`");
    expect(errors("tag a : ARRAY[0..2] OF DINT", "st m", "  x := a;")[0]).toBe("E403 `a` is an array: use one of its elements, `a[0]`");
    expect(errors("tag a : ARRAY[0..2] OF DINT", "st m", "  a[0] := 1.5;")[0]).toMatch(/^E404 `a` is used as REAL .* but declared as DINT/);
  });

  it("undeclared, an index asks for a declaration", () => {
    expect(errors("st m", "  x := b[2];")[0]).toBe("E403 `b[2]` needs an array tag: declare it, e.g. `tag b : ARRAY[0..9] OF DINT`");
  });
});

describe("arrays: export and import", () => {
  const chart = src(
    "tag levels : ARRAY[0..2] OF REAL \"levels\"",
    "  [1] = 2.5",
    "tag counts : ARRAY[0..1] OF DINT",
    "  [0] = 31",
    "tag flags : ARRAY[0..31] OF BOOL",
    "  [0] = 1",
    "  [3] = 1",
    "tag names : ARRAY[0..1] OF STRING",
    "  [1] = 'B'",
    "tag t : ARRAY[0..1] OF TIMER",
    "ladder main",
    "rung go  [MOV 1 counts[1]]",
    "rung flags[0]  [MOV 2.0 levels[2]]",
    "rung go  [MOV names[1] names[0]]",
    "rung go  [TON t[1] 2s]",
  );

  it("a DINT array exactly as Studio writes one; the others in the same shape", () => {
    const text = exportL5X(chart, { fileName: "t.qsfc" }).text!;
    expect(text).toContain('<Tag Name="counts" TagType="Base" DataType="DINT" Dimensions="2" Radix="Decimal" Constant="false" ExternalAccess="Read/Write">');
    expect(text).toContain("<![CDATA[[31,0]]]>");
    expect(text).toContain('<Array DataType="DINT" Dimensions="2" Radix="Decimal">\r\n<Element Index="[0]" Value="31"/>\r\n<Element Index="[1]" Value="0"/>\r\n</Array>');
    expect(text).toContain("<![CDATA[[0.00000000e+000,2.50000000e+000,0.00000000e+000]]]>");
    expect(text).toContain("<![CDATA[[9]]]>"); // BOOL: bits 0 and 3 of one DINT
    expect(text).toContain("<![CDATA[[[0,0,0],[0,2000,0]]]]>"); // t[1]'s preset from its box
  });

  it("imported back as the same lines", () => {
    const back = importL5X(exportL5X(chart, { fileName: "t.qsfc" }).text!).source;
    for (const l of ['tag levels : ARRAY[0..2] OF REAL "levels"', "  [1] = 2.5", "tag counts : ARRAY[0..1] OF DINT", "  [0] = 31", "tag flags : ARRAY[0..31] OF BOOL", "  [3] = 1", "tag names : ARRAY[0..1] OF STRING", "  [1] = 'B'", "tag t : ARRAY[0..1] OF TIMER", "  [1] = 2s"]) {
      expect(back).toContain(l);
    }
    expect(compile(back, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("Studio's own DINT array (LogixLibraries Dev_MoxaEDS: Response, [31,0]) reads as `ARRAY[0..1] OF DINT` with `[0] = 31`", () => {
    const studio = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="32.01" TargetName="p" TargetType="Program" ContainsContext="true">',
      '<Controller Use="Context" Name="c"><Programs Use="Context"><Program Use="Target" Name="p" MainRoutineName="main"><Tags>',
      '<Tag Name="Response" TagType="Base" DataType="DINT" Dimensions="2" Radix="Decimal" Constant="false" ExternalAccess="Read Only">',
      '<Data Format="L5K"><![CDATA[[31,0]]]></Data>',
      '<Data Format="Decorated"><Array DataType="DINT" Dimensions="2" Radix="Decimal"><Element Index="[0]" Value="31"/><Element Index="[1]" Value="0"/></Array></Data>',
      "</Tag></Tags><Routines>",
      '<Routine Name="main" Type="ST"><STContent><Line Number="0"><![CDATA[x := Response[0];]]></Line></STContent></Routine>',
      "</Routines></Program></Programs></Controller></RSLogix5000Content>",
    ].join("\n");
    const src2 = importL5X(studio).source;
    expect(src2).toContain("tag Response : ARRAY[0..1] OF DINT\n  [0] = 31");
  });
});

describe("arrays: simulation", () => {
  const value = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;

  it("each element is a tag; a[i] reads and writes the element at i; outside: a note, no write", () => {
    const s = new Simulator(compile(src("tag levels : ARRAY[0..2] OF REAL", "  [1] = 2.5", "tag i : DINT", "st main", "  levels[i] := levels[1] + i;", "  i := i + 1;"), { fileName: "t.qsfc" }));
    for (let k = 0; k < 4; k++) s.scan();
    expect([value(s, "levels[0]"), value(s, "levels[1]"), value(s, "levels[2]")]).toEqual([2.5, 3.5, 5.5]);
    expect(s.trace.some((e) => e.kind === "note" && e.text.startsWith("levels[3] is outside the array (0 to 2)"))).toBe(true);
  });

  it("ladder: MOV into a[i], a TIMER array element times out, contacts and comparisons on elements", () => {
    const s = new Simulator(
      compile(src("tag levels : ARRAY[0..2] OF DINT", "tag t : ARRAY[0..1] OF TIMER", "tag i : DINT", "ladder main", "rung go  [MOV 7 levels[i]]", "rung go  [TON t[1] 200ms]", "rung t[1].DN  ( done )", "rung levels[2] > 0  ( lamp )"), { fileName: "t.qsfc" }),
    );
    s.setTag("go", true);
    s.setTag("i", 2);
    for (let k = 0; k < 5; k++) s.scan();
    expect([value(s, "levels[2]"), value(s, "done"), value(s, "lamp")]).toEqual([7, true, true]);
  });
});
