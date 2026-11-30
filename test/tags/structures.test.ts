/**
 * Phase 6a-4: user-defined structures. `type … end` blocks (decided 2026-11-30), tags of a
 * structure type (or arrays of them) with value lines below (`  speed = 1500`), member checks,
 * the export's <DataTypes> and data as Studio writes them (testpack/tp19_udt_machine.L5X: its
 * CmdFromLine reads back and exports with the same L5K and Decorated data), the simulation.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { Simulator } from "../../src/sim/index.js";

const src = (...lines: string[]) => [...lines, ""].join("\n");
const errors = (...lines: string[]) =>
  compile(src(...lines), { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

const PUMP = ["type Pump \"Motor with feedback\"", "  running : BOOL   \"Feedback\"", "  ready   : BOOL", "  speed   : REAL   \"rpm\"", "  faults  : ARRAY[0..1] OF DINT", "  name    : STRING", "  t       : TIMER", "end"];

describe("type blocks and structure tags", () => {
  it("a tag of a type declared below it, with its values; the tag table holds them", () => {
    const r = compile(src("tag p : Pump \"Feed pump\"", "  speed = 1500", "  faults[1] = 3", "  name = 'P-101'", "  t = 2s", ...PUMP, "st main", "  x := p.speed;"), { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.tags.find((t) => t.name === "p")).toMatchObject({
      type: "STRUCT",
      udt: "Pump",
      values: [{ path: "speed", value: 1500 }, { path: "faults[1]", value: 3 }, { path: "name", value: "P-101" }, { path: "t", value: 2000 }],
    });
    expect(r.tags.find((t) => t.name === "x")?.type).toBe("REAL"); // a member's type is evidence
  });

  it("errors in a type: unknown type, used inside itself, a member twice, no members, not closed", () => {
    expect(errors("tag p : Pmp", "st m", "  x := 1;")[0]).toMatch(/^E409 unknown type `Pmp`/);
    expect(errors("type A", "  b : B", "end", "type B", "  a : A", "end", "st m", "  x := 1;")).toEqual([
      "E409 `A` is used inside itself: a structure can't hold itself",
      "E409 `B` is used inside itself: a structure can't hold itself",
    ]);
    expect(errors("type A", "  x : DINT", "  X : REAL", "end", "st m", "  y := 1;")[0]).toBe("E408 `A` has a member `X` already");
    expect(errors("type A", "end", "st m", "  y := 1;")[0]).toBe("E409 `A` has no members: write one per line, `speed : REAL`");
    expect(errors("type A", "  x : DINT", "st m", "  y := 1;").some((e) => e.startsWith("E206"))).toBe(true);
  });

  it("value lines: unknown member, a structure given one value, outside an array, wrong type", () => {
    const base = ["tag p : Pump", ...PUMP, "st m", "  x := p.speed;"];
    const at = (line: string) => errors(base[0]!, line, ...base.slice(1))[0];
    expect(at("  spd = 1")).toBe("E417 `Pump` has no member `spd` (in `p`)");
    expect(at("  faults = 1")).toMatch(/^E417 `faults` holds several values/);
    expect(at("  faults[2] = 1")).toMatch(/^E417 `faults\[2\]` is outside/);
    expect(at("  speed = fast")).toMatch(/^E417 `fast` is not a REAL value/);
  });

  it("in the code: members checked (with a suggestion), the structure used whole is E403", () => {
    const base = ["tag p : Pump", "tag l : ARRAY[0..1] OF Pump", ...PUMP, "st m"];
    expect(errors(...base, "  x := p.spd;")[0]).toBe("E401 `p.spd`: `Pump` has no member `spd` (did you mean `speed`?)");
    expect(errors(...base, "  x := p;")[0]).toBe("E403 `p` is a structure: use one of its members, `p.member`");
    expect(errors(...base, "  x := l[1].speed + p.faults[1];", "  IF p.name.LEN > 0 AND p.t.DN THEN y := 1; END_IF;")).toEqual([]);
  });
});

describe("structures: export and import", () => {
  const chart = src(...PUMP, "type Line", "  pumps : ARRAY[0..1] OF Pump", "end", "tag p : Pump", "  ready = 1", "  speed = 1500", "  name = 'P-101'", "tag l : Line", "  pumps[1].speed = 20", "ladder main", "rung go  [TON p.t 2s]", "rung p.t.DN  ( done )", "rung go  [MOV 2.5 l.pumps[0].speed]");

  it("the definitions in the context (BOOLs packed in a hidden SINT), the data as Studio writes it", () => {
    const text = exportL5X(chart, { fileName: "t.qsfc" }).text!.replace(/\r\n/g, "\n");
    expect(text).toContain('<DataType Name="Line" Family="NoFamily" Class="User">');
    expect(text).toContain('<Member Name="ZZZZZZZZZZPump0" DataType="SINT" Dimension="0" Radix="Decimal" Hidden="true" ExternalAccess="Read/Write"/>');
    expect(text).toContain('<Member Name="ready" DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="ZZZZZZZZZZPump0" BitNumber="1" ExternalAccess="Read/Write"/>');
    expect(text).toContain('<Member Name="pumps" DataType="Pump" Dimension="2" Radix="NullType" Hidden="false" ExternalAccess="Read/Write"/>');
    expect(text).toContain('<Tag Name="p" TagType="Base" DataType="Pump" Constant="false" ExternalAccess="Read/Write">');
    expect(text).toContain("<![CDATA[[2,1.50000000e+003,[0,0],[5,'P-101"); // the hidden SINT holds ready (bit 1)
    expect(text).toContain('<DataValueMember Name="PRE" DataType="DINT" Radix="Decimal" Value="2000"/>'); // the box's preset
    expect(text).toContain('<ArrayMember Name="pumps" DataType="Pump" Dimensions="2" Radix="NullType">');
  });

  it("imported back: the type blocks and the value lines", () => {
    const back = importL5X(exportL5X(chart, { fileName: "t.qsfc" }).text!).source;
    for (const l of ["type Pump \"Motor with feedback\"", "  running : BOOL                 \"Feedback\"", "  faults  : ARRAY[0..1] OF DINT", "tag p : Pump", "  ready = 1", "  name = 'P-101'", "  t = 2s", "tag l : Line", "  pumps[1].speed = 20.0"]) {
      expect(back).toContain(l);
    }
    expect(compile(back, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("testpack/tp19 (Studio's own): CmdFromLine reads back and exports with the same L5K and Decorated data", () => {
    const orig = readFileSync("testpack/tp19_udt_machine.L5X", "utf8").replace(/\r\n/g, "\n");
    const m = importL5X(orig).source.split("\n");
    const types: string[] = [];
    let inType = false;
    for (const l of m) {
      if (l.startsWith("type ")) inType = true;
      if (inType) types.push(l);
      if (l === "end") inType = false;
    }
    const start = m.findIndex((l) => l.startsWith("  tag CmdFromLine"));
    const tag = [m[start]!.trim()];
    for (let i = start + 1; m[i]!.startsWith("    "); i++) tag.push(`  ${m[i]!.trim()}`);
    expect(tag.length).toBeGreaterThan(30);
    const out = exportL5X([...types, ...tag, "st main", "  x := CmdFromLine.Mode;", ""].join("\n"), { fileName: "t.qsfc" }).text!.replace(/\r\n/g, "\n");
    const data = (t: string, format: string) => {
      const i = t.indexOf('<Tag Name="CmdFromLine"');
      const a = t.indexOf(`<Data Format="${format}">`, i);
      return t.slice(a, t.indexOf("</Data>", a)).replace(/\s+/g, "");
    };
    expect(data(out, "L5K")).toBe(data(orig, "L5K"));
    expect(data(out, "Decorated")).toBe(data(orig, "Decorated"));
  });
});

describe("structures: simulation", () => {
  it("each leaf a tag; ST and ladder through members and indexes; a timer member times out", () => {
    const s = new Simulator(
      compile(
        src(...PUMP, "type Line", "  pumps : ARRAY[0..1] OF Pump", "end", "tag l1 : Line", "  pumps[0].t = 200ms", "tag i : DINT = 1", "ladder lad", "rung go  [TON l1.pumps[0].t 200ms]", "rung l1.pumps[0].t.DN  ( done )", "rung go  [MOV 7.5 l1.pumps[i].speed]", "rung l1.pumps[1].speed > 7.0  ( fast )"),
        { fileName: "t.qsfc" },
      ),
    );
    s.setTag("go", true);
    for (let k = 0; k < 5; k++) s.scan();
    const v = (n: string) => s.tagList().find((t) => t.name === n)?.value;
    expect([v("done"), v("fast"), v("l1.pumps[1].speed"), v("l1.pumps[0].t")]).toEqual([true, true, 7.5, 200]);
  });

  it("starts from its value lines", () => {
    const s = new Simulator(compile(src("tag p : Pump", "  speed = 1500", "  name = 'P-101'", ...PUMP, "st main", "  x := p.speed + 1.0;"), { fileName: "t.qsfc" }));
    s.scan();
    const v = (n: string) => s.tagList().find((t) => t.name === n)?.value;
    expect([v("p.speed"), v("p.name"), v("x")]).toEqual([1500, "P-101", 1501]);
  });
});
