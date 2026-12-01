/**
 * Phase 6a-2: STRING (Logix's 82-character STRING: LEN, DATA). Declared with a quoted value,
 * inferred from string literals, exported as Studio writes it (TP6_Machine.L5X), imported back,
 * simulated (assignment, comparison, .LEN).
 */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { Simulator } from "../../src/sim/index.js";
import { readStringLiteral, stringL5K, stringLiteral } from "../../src/model/types.js";

const src = (...lines: string[]) => [...lines, ""].join("\n");
const diags = (...lines: string[]) => compile(src(...lines), { fileName: "t.qsfc" }).diagnostics.map((d) => `${d.code} ${d.message}`);

describe("STRING literals", () => {
  it("reads Logix's $ escapes; writes them back", () => {
    expect(readStringLiteral("'it$'s $$5 $0D$0A'", 0)).toEqual({ value: "it's $5 \r\n", end: 18, closed: true });
    expect(readStringLiteral("'open", 0).closed).toBe(false);
    expect(stringLiteral("it's $5\t")).toBe("'it$'s $$5$09'");
    expect(readStringLiteral(stringLiteral("a'b$c\n"), 0).value).toBe("a'b$c\n");
  });

  it("L5K: LEN, then DATA padded with $00 to 82 characters (as Studio)", () => {
    const l5k = stringL5K("Vitesse du Convoyeur");
    expect(l5k.startsWith("[20,'Vitesse du Convoyeur$00")).toBe(true);
    expect(l5k).toBe(`[20,'Vitesse du Convoyeur${"$00".repeat(62)}']`);
    expect(stringL5K("")).toBe(`[0,'${"$00".repeat(82)}']`);
  });
});

describe("STRING tags", () => {
  it("a quoted value, spaces included; E417 for a value without quotes, not closed, or too long", () => {
    expect(diags("tag name : STRING = 'Batch A' \"recipe\"", "st main", "  name := 'B';")).toEqual([]);
    expect(diags("tag name : STRING = Batch", "st main", "  name := 'B';")[0]).toMatch(/^E417 `Batch` is not a STRING value/);
    expect(diags("tag name : STRING = 'open", "st main", "  name := 'B';")[0]).toMatch(/^E417 the STRING value is not closed/);
    expect(diags(`tag name : STRING = '${"x".repeat(83)}'`, "st main", "  name := 'B';")[0]).toMatch(/^E417 a STRING holds at most 82 characters; this one has 83/);
  });

  it("inferred from a string literal; mixing with a number or a BOOL is E404", () => {
    const r = compile(src("st main", "  label := 'start';", "  IF label = 'stop' THEN x := 1; END_IF;"), { fileName: "t.qsfc" });
    expect(r.tags.find((t) => t.name === "label")?.type).toBe("STRING");
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diags("st main", "  label := 'start';", "  label := 5;")[0]).toMatch(/^E404 `label` is used as STRING .* and as DINT/);
    expect(diags("tag n : DINT", "st main", "  n := 'five';")[0]).toMatch(/^E404 `n` is used as STRING .* but declared as DINT/);
  });

  it("a STRING with a value is kept when the code doesn't use it (SPEC §7.4), as a number with a value", () => {
    const r = compile(src("tag note : STRING = 'later'", "st main", "  x := 1;"), { fileName: "t.qsfc" });
    expect(r.diagnostics.map((d) => d.code)).not.toContain("W404");
    expect(r.tags.find((t) => t.name === "note")).toMatchObject({ type: "STRING", initialText: "later" });
  });

  it("`x.LEN` on an unknown tag suggests STRING", () => {
    expect(diags("st main", "  n := x.LEN;")[0]).toBe("E402 type of `x` unknown (it has member `.LEN`): add `tag x : STRING`");
  });
});

describe("STRING: export and import", () => {
  const chart = src("tag name : STRING = 'Batch A' \"recipe\"", "tag empty : STRING", "st main", "  IF name = 'B' THEN empty := 'it$'s'; END_IF;");

  it("exported with LEN and DATA, the text in quotes (as Studio)", () => {
    const text = exportL5X(chart, { fileName: "t.qsfc" }).text!;
    expect(text).toContain('<Tag Name="name" TagType="Base" DataType="STRING" Constant="false" ExternalAccess="Read/Write">');
    expect(text).toContain(`<![CDATA[[7,'Batch A${"$00".repeat(75)}']]]>`);
    expect(text).toContain('<DataValueMember Name="LEN" DataType="DINT" Radix="Decimal" Value="7"/>');
    expect(text).toContain("<![CDATA['Batch A']]>");
    expect(text).toContain("<![CDATA['']]>");
  });

  it("imported back as the same tag lines", () => {
    const back = importL5X(exportL5X(chart, { fileName: "t.qsfc" }).text!).source;
    expect(back).toContain("tag name : STRING = 'Batch A' \"recipe\"");
    expect(back).toContain("tag empty : STRING");
    expect(compile(back, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("Studio's own STRING members read back (testpack/tp19_udt_machine.L5X keeps them inside structures: no crash)", async () => {
    const { readFileSync } = await import("node:fs");
    const r = importL5X(readFileSync("testpack/tp19_udt_machine.L5X", "utf8"));
    expect(r.source.length).toBeGreaterThan(0);
  });
});

describe("STRING: simulation", () => {
  const sim = (...lines: string[]) => new Simulator(compile(src(...lines), { fileName: "t.qsfc" }));
  const value = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;

  it("starts at its value; assignment, comparison and .LEN work", () => {
    const s = sim("tag name : STRING = 'Batch A'", "tag n : DINT", "tag same : BOOL", "st main", "  n := name.LEN;", "  same := name = 'Batch A';", "  name := 'B';");
    expect(value(s, "name")).toBe("Batch A");
    s.scan();
    expect([value(s, "n"), value(s, "same"), value(s, "name")]).toEqual([7, true, "B"]);
    s.scan();
    expect([value(s, "n"), value(s, "same")]).toEqual([1, false]);
  });

  it("a value set by hand is cut to 82 characters", () => {
    const s = sim("tag name : STRING", "st main", "  IF name = 'x' THEN name := 'y'; END_IF;");
    s.setTag("name", "z".repeat(90));
    expect(String(value(s, "name")).length).toBe(82);
  });
});

describe("string types (decided 2026-11-30: `type STR_8 : STRING[8]`)", () => {
  const chart = src(
    "type STR_8 : STRING[8] \"Short text\"",
    "type Dev",
    "  name : STR_8",
    "end",
    "tag label : STR_8 = 'Pump 1'",
    "tag names : ARRAY[0..2] OF STR_8",
    "  [1] = 'Feed'",
    "tag d : Dev",
    "  name = 'P-1'",
    "init idle",
    "  names[0] := label;",
    "  n := label.LEN;",
    "-- d.name = 'P-1' -> idle",
  );
  it("a STRING of its own length: too long is E417; its tags are STRINGs", () => {
    expect(diags("type STR_8 : STRING[8]", "tag s : STR_8 = '123456789'", "init idle", "  s := 'a';", "-- go -> idle")[0]).toBe("E417 a STR_8 holds at most 8 characters; this one has 9");
    expect(diags("type S : STRING[0]", "init idle", "-- go -> idle")[0]).toMatch(/^E409 a string type holds 1 to 65535 characters/);
    expect(compile(chart, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(compile(chart, { fileName: "t.qsfc" }).tags.find((t) => t.name === "label")).toMatchObject({ type: "STRING", udt: "STR_8", initialText: "Pump 1" });
  });
  it("exports as Studio writes a StringFamily type and its tags", () => {
    const xml = exportL5X(chart, { fileName: "t.qsfc" }).text!;
    expect(xml).toContain('<DataType Name="STR_8" Family="StringFamily" Class="User">');
    expect(xml).toContain('<Member Name="DATA" DataType="SINT" Dimension="8" Radix="ASCII" Hidden="false" ExternalAccess="Read/Write"/>');
    expect(xml).toContain("<![CDATA[[6,'Pump 1$00$00']]]>");
    expect(xml).toContain('<DataValueMember Name="DATA" DataType="STR_8" Radix="ASCII">');
    expect(xml).toContain('<Tag Name="names" TagType="Base" DataType="STR_8" Dimensions="3"');
    expect(xml).toContain('<StructureMember Name="name" DataType="STR_8">');
  });
  it("imports back to the same lines", () => {
    const back = importL5X(exportL5X(chart, { fileName: "t.qsfc" }).text!);
    expect(back.errors).toBe(0);
    expect(back.source).toContain('type STR_8 : STRING[8] "Short text"\n');
    expect(back.source).toContain("tag label : STR_8 = 'Pump 1'\n");
    expect(back.source).toContain("tag names : ARRAY[0..2] OF STR_8\n  [1] = 'Feed'\n");
  });
});
