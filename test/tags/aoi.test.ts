import { describe, expect, it } from "vitest";
import { parse } from "../../src/parse/index.js";

const GEMMA = `program m
aoi GEMMA rev 1.2 "Mode manager"
  in Cde_Start, Cde_Hold : BOOL "Start command"
  out A1_Idle : BOOL "Idle"
  local Gemma_FS : BOOL
  ladder Logic
  rung Cde_Start ( A1_Idle )
end
tag Gma : GEMMA
sfc m
init idle
-- go
step run
-- NOT go -> idle
`;

describe("aoi blocks (6b-1)", () => {
  it("parses an aoi block, its parameters and its logic", () => {
    const r = parse(GEMMA);
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const a = r.program.aois![0]!;
    expect(a.name.text).toBe("GEMMA");
    expect(a.revision).toBe("1.2");
    expect(a.description).toBe("Mode manager");
    expect(a.params.map((p) => `${p.usage} ${p.name.text}:${p.type}`)).toEqual(["in Cde_Start:BOOL", "in Cde_Hold:BOOL", "out A1_Idle:BOOL", "local Gemma_FS:BOOL"]);
    expect(a.routines.map((x) => x.name.text)).toEqual(["Logic"]);
    expect(r.program.routines.map((x) => x.kind)).toEqual(["sfc"]);
  });
});

import { analyzeTags } from "../../src/tags/analyze.js";

const errs = (src: string): string[] => {
  const p = parse(src);
  return [...p.diagnostics, ...analyzeTags(p.program).diagnostics].filter((d) => d.severity === "error").map((d) => `${d.code} ${d.span.line}`);
};

describe("aoi instances and calls (6b-1)", () => {
  const head = `program m
aoi Mix
  in Run : BOOL
  inout Level : REAL
  out Done : BOOL
  local Busy : BOOL
  ladder Logic
  rung Run ( Busy )
  rung Busy ( Done )
end
tag k1 : Mix
tag lv : REAL
tag ks : ARRAY[0..1] OF Mix
`;
  it("accepts calls in ladder and ST, instances whole or elements", () => {
    expect(errs(`${head}ladder r\nrung go [Mix k1 lv] ( x )\nrung go [Mix ks[1] lv]\nrung k1.Done ( y )\nst s\n  Mix(k1, lv);\n`)).toEqual([]);
  });
  it("E403: the first argument isn't an instance, or the count is wrong", () => {
    expect(errs(`${head}ladder r\nrung go [Mix lv lv]\nrung go [Mix k1]\nrung go [Mix ks lv]\n`)).toEqual(["E403 15", "E403 16", "E403 17"]);
  });
  it("E421: the logic names something that isn't its own", () => {
    expect(errs(`program m
aoi A
  in Run : BOOL
  ladder Logic
  rung Run lv ( EnableOut )
end
tag lv : BOOL
ladder r
rung lv ( q )
`)).toEqual(["E421 5"]);
  });
  it("E409: no Logic routine, or an SFC; E206: no end", () => {
    expect(errs("program m\naoi A\n  in Run : BOOL\n  ladder Other\n  rung Run ( EnableOut )\nend\n")).toContain("E409 2");
    expect(errs("program m\naoi A\n  in Run : BOOL\n  ladder Logic\n  rung Run ( EnableOut )\n")).toContain("E206 2");
  });
});

import { compile, exportL5X } from "../../src/compile.js";

describe("aoi export (6b-2)", () => {
  const src = `program m
aoi Mix rev 2.1 "Mixer"
  in a, b : BOOL
  in n : DINT = 5
  out c : BOOL = 1
  inout lv : REAL
  local f : BOOL = 1
  local t : TIMER
  ladder Logic
  rung a [TON t 2s] ( f )
  rung t.DN ( c )
end
tag k1 : Mix
  b = 1
tag lv : REAL
ladder r
rung go [Mix k1 lv] ( x )
`;
  const xml = exportL5X(src, { fileName: "m.qsfc", exportDate: new Date(2026, 10, 30) }).text!;
  it("writes the definition in the context, between Modules and Tags", () => {
    expect(xml).toMatch(/<\/Modules>\r\n<AddOnInstructionDefinitions Use="Context">\r\n<AddOnInstructionDefinition Use="Context" Name="Mix" Revision="2.1"/);
    expect(xml).toContain('<Parameter Name="lv" TagType="Base" DataType="REAL" Usage="InOut" Radix="Float" Required="true" Visible="true" Constant="false"/>');
    expect(xml).toContain('<LocalTag Name="t" DataType="TIMER" ExternalAccess="None">');
    expect(xml).toContain("<![CDATA[[0,2000,0]]]>"); // the box's preset is t's default
    expect(xml).toContain("<![CDATA[XIC(a)TON(t,?,?)OTE(f);]]>");
    expect(xml).not.toContain('<DataType Name="Mix"');
  });
  it("packs an instance's BOOLs in a leading DINT, then the rest in order", () => {
    // EnableIn 1 (bit 0), b 1 (bit 3), c 1 (bit 4), f 1 (bit 5): 57; then n, then t
    expect(xml).toMatch(/<Tag Name="k1" TagType="Base" DataType="Mix"[^]*?<!\[CDATA\[\[57,5,\[0,2000,0\]\]\]\]>/);
    expect(xml).toContain('<DataValueMember Name="EnableIn" DataType="BOOL" Value="1"/>');
    expect(xml).not.toMatch(/<DataValueMember Name="(f|t|lv)"/);
  });
  it("E409: an in or out parameter is atomic", () => {
    expect(errs("program m\naoi A\n  in s : STRING\n  ladder Logic\n  rung EnableIn ( EnableOut )\nend\n")).toContain("E409 3");
  });
});

import { readFileSync } from "node:fs";
import { importL5X } from "../../src/import/index.js";

describe("aoi import (6b-3)", () => {
  const studio = readFileSync("testpack/tp19_udt_machine.L5X", "utf8");
  const imported = importL5X(studio);
  const back = exportL5X(imported.source, { fileName: "Machine.qsfc" }).text!;
  const section = (xml: string, re: RegExp): string => {
    const lines = xml.replace(/\r/g, "").split("\n");
    const i = lines.findIndex((l) => re.test(l));
    const end = lines.findIndex((l, j) => j > i && /^<\/(AddOnInstructionDefinition|Tag)>$/.test(l));
    return lines.slice(i, end + 1).join("\n").replace(/ Use="\w+"/, "").replace(/CreatedDate="[^"]*" CreatedBy="[^"]*" EditedDate="[^"]*" EditedBy="[^"]*" /, "");
  };
  it("reads GEMMA as an aoi block and its instance as a tag: 0 errors", () => {
    expect(imported.errors).toBe(0);
    expect(imported.source).toContain('aoi GEMMA rev 1.0 "Modes de marches et d\'arrêts"');
    expect(imported.source).toMatch(/\n  local Gemma_FS +: BOOL  "Premier balayage"\n  ladder Logic\n/);
    expect(imported.source).toContain('tag Gma : GEMMA "Instance du bloc-fonction GEMMA"\n');
    expect(imported.source).toContain("rung [GEMMA Gma]");
  });
  it("an Add-On Instruction's own export says to import a program that uses it", () => {
    expect(importL5X(readFileSync("testpack/tp17_aoi_gemma.L5X", "utf8")).error).toMatch(/Add-On Instruction's export/);
  });
  it("writes the definition and the instance back as Studio wrote them", () => {
    expect(section(back, /^<AddOnInstructionDefinition /)).toBe(section(studio, /^<AddOnInstructionDefinition /));
    expect(section(back, /^<Tag Name="Gma"/)).toBe(section(studio, /^<Tag Name="Gma"/));
  });
});

import { Simulator } from "../../src/sim/index.js";

describe("aoi alias parameters (decided 2026-11-30: `alias` after the type)", () => {
  const src = `program m
aoi Ilk "Interlocks"
  in Inp : DINT alias Inputs "All inputs"
  in Inp_Stop : BOOL alias Inputs.2 "Stop input"
  out Sts_OK : BOOL
  out Sts_Bit0 : BOOL alias Sts.0
  local Inputs : DINT
  local Sts : DINT
  ladder Logic
  rung NOT Inp_Stop ( Sts_OK )
  rung Sts_OK ( Sts_Bit0 )
end
tag k : Ilk
ladder main
rung [Ilk k]
`;
  it("parses, checks and exports: an alias is not stored, written as Studio does", () => {
    expect(errs(src)).toEqual([]);
    const xml = exportL5X(src, { fileName: "m.qsfc" }).text!;
    expect(xml).toContain('<Parameter Name="Inp_Stop" TagType="Alias" Usage="Input" Radix="Decimal" AliasFor="Inputs.2" Required="false" Visible="true" ExternalAccess="Read/Write">');
    // the BOOL word holds EnableIn (1) and Sts_OK; then the locals Inputs and Sts
    expect(xml).toMatch(/<Tag Name="k"[^]*?<!\[CDATA\[\[1,0,0\]\]\]>/);
    expect(xml).toContain('<DataValueMember Name="Inp_Stop" DataType="BOOL" Value="0"/>');
  });
  it("E421: an alias of something the instruction doesn't have; E409 / E417 misuse", () => {
    expect(errs(src.replace("alias Inputs.2", "alias Other.2"))).toContain("E421 4");
    expect(errs(src.replace("  local Sts : DINT", "  local Sts : DINT alias Inputs"))).toContain("E409 8");
    expect(errs(src.replace("alias Inputs.2", "alias Inputs.2 = 1"))).toContain("E417 4");
  });
  it("simulates: the alias reads and writes its target's bit, from inside and from outside", () => {
    const s = new Simulator(compile(src, { fileName: "m.qsfc" }));
    s.scan();
    expect([s.valueOf("k.Sts_OK")?.value, s.valueOf("k.Sts_Bit0")?.value]).toEqual([true, true]);
    s.setTag("k.Inp", 4);
    s.scan();
    expect([s.valueOf("k.Inp_Stop")?.value, s.valueOf("k.Sts_OK")?.value, s.valueOf("k.Sts_Bit0")?.value]).toEqual([true, false, false]);
  });
  it("imports back: the same alias lines", () => {
    const back = importL5X(exportL5X(src, { fileName: "m.qsfc" }).text!);
    expect(back.errors).toBe(0);
    expect(back.source).toMatch(/\n  in Inp_Stop +: BOOL alias Inputs\.2 +"Stop input"\n/);
    expect(back.source).toMatch(/\n  out Sts_Bit0 +: BOOL alias Sts\.0\n/);
  });
});

describe("aoi required parameters (decided 2026-11-30: `required` after the type)", () => {
  const src = `program m
aoi Scale2
  in Raw : DINT required
  in Span : REAL = 100.0
  out Value : REAL required
  out Ok : BOOL
  st Logic
    Value := Raw * Span / 1000.0;
    Ok := Raw > 0;
end
tag s : Scale2
tag v : REAL
tag raw : DINT = 500
st main
  Scale2(s, raw, v);
`;
  it("a call gives the instance, then each required parameter in order", () => {
    expect(errs(src)).toEqual([]);
    expect(errs(src.replace("Scale2(s, raw, v);", "Scale2(s, raw);"))).toEqual(["E403 15"]);
  });
  it("exports Required, imports it back", () => {
    const xml = exportL5X(src, { fileName: "m.qsfc" }).text!;
    expect(xml).toContain('<Parameter Name="Raw" TagType="Base" DataType="DINT" Usage="Input" Radix="Decimal" Required="true" Visible="true" ExternalAccess="Read/Write">');
    expect(xml).toContain('<Parameter Name="Span" TagType="Base" DataType="REAL" Usage="Input" Radix="Float" Required="false"');
    const back = importL5X(xml);
    expect(back.errors).toBe(0);
    expect(back.source).toMatch(/\n  in Raw +: DINT required\n/);
    expect(back.source).toMatch(/\n  out Value +: REAL required\n/);
  });
  it("simulates: the input takes the argument's value, the output is copied to its argument", () => {
    const s = new Simulator(compile(src, { fileName: "m.qsfc" }));
    s.scan();
    expect([s.valueOf("s.Raw")?.value, s.valueOf("v")?.value, s.valueOf("s.Ok")?.value]).toEqual([500, 50, true]);
  });
  it("E409: a local tag isn't required", () => {
    expect(errs("program m\naoi A\n  local x : BOOL required\n  ladder Logic\n  rung EnableIn ( EnableOut )\nend\n")).toContain("E409 3");
  });
});
