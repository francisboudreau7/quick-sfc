/**
 * Logix ST forms found importing real programs (LogixLibraries, 2026-11-30): `/* … *\/` block
 * comments, GSV / SSV's object names, a structure or an array passed whole to an instruction.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";

const errors = (...lines: string[]): string[] =>
  compile([...lines, ""].join("\n"), { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
const tagNames = (...lines: string[]): string[] => compile([...lines, ""].join("\n"), { fileName: "t.qsfc" }).tags.map((t) => t.name).sort();

describe("more Logix forms found importing LogixLibraries", () => {
  it("FOut.[i]: a bit of an integer chosen at run time, read and written", async () => {
    const src = ["tag f : DINT", "tag i : DINT = 2", "tag b : BOOL", "st main", "  f.[i] := TRUE;", "  b := f.[i + 1 - 1];", ""].join("\n");
    const r = compile(src, { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const { Simulator } = await import("../../src/sim/index.js");
    const s = new Simulator(r);
    s.scan();
    expect([s.valueOf("f")?.value, s.valueOf("b")?.value]).toEqual([4, true]);
  });
  it("64-bit limits are written exactly (a JavaScript number would round them)", async () => {
    const { exportL5X: ex } = await import("../../src/compile.js");
    const xml = ex(["tag a : LINT = 9223372036854775807", "tag b : ULINT = 18446744073709551615", "st main", "  a := a;", "  b := b;", ""].join("\n"), { fileName: "t.qsfc" }).text!;
    expect(xml).toContain('Value="9223372036854775807"');
    expect(xml).toContain('Value="18446744073709551615"');
  });
});

describe("qSFC keywords as names (decided 2026-11-30)", () => {
  it("a tag, a parameter or a member may be named Init, Tag, Step…; a keyword starts a line only before a name", () => {
    expect(
      errors(
        "aoi Seq",
        "  local Init : BOOL",
        "  in Tag : DINT",
        "  st Logic",
        "    Init := Tag > 0;",
        "end",
        "tag s : Seq",
        "tag Step : DINT",
        "init idle",
        "  N: Step := Step + 1;",
        "-- s.Tag > 2",
        "step run",
        "-- go -> idle",
        "st other",
        "  Step := 0;",
        "  end := 1;",
      ),
    ).toEqual([]);
    expect(errors("init step", "-- go -> step")[0]).toMatch(/^E108/);
  });
});

describe("Logix ST forms", () => {
  it("a /* */ comment, on one line or several, holds no tags", () => {
    expect(tagNames("tag n : DINT", "st main", "  /*", "  Generates precision pulses", "  */", "  n := 1; /* the count */")).toEqual(["n"]);
  });
  it("GSV / SSV: the class, the instance and the attribute aren't tags; the last argument is", () => {
    expect(tagNames("tag t : LINT", "st main", "  GSV(WallClockTime, , CurrentValue, t);", "ladder r", "rung go [SSV Task MainTask Rate t]")).toEqual(["go", "t"]);
  });
  it("a structure or an array passed whole to an instruction is a use, not E403", () => {
    expect(errors("type V", "  x : REAL", "end", "tag a : V", "tag b : V", "tag arr : ARRAY[0..3] OF DINT", "tag n : DINT", "st main", "  COP(a, b, 1);", "  SIZE(arr, 0, n);", "ladder r", "rung go [COP arr arr 2]")).toEqual([]);
    expect(errors("type V", "  x : REAL", "end", "tag a : V", "tag b : V", "st main", "  b := a;")).toEqual(["E403 `b` is a structure: use one of its members, `b.member`", "E403 `a` is a structure: use one of its members, `a.member`"]);
  });
});

import { exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";

describe("MESSAGE and MODULE (decided 2026-11-30: a MESSAGE's setup on value lines)", () => {
  const msg = ["tag m : MESSAGE \"Read id\"", "  MessageType = 'CIP Generic'", "  ServiceCode = 16#0001", "  DestinationTag = 'buf'", "tag buf : DINT", "ladder main", "rung go [MSG m]", "rung m.DN ( done )"];
  it("a MESSAGE tag: its members are Logix's, the tag its setup names is used", () => {
    const r = compile([...msg, ""].join("\n"), { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning").map((d) => d.code)).toEqual([]);
    expect(r.tags.find((t) => t.name === "m")?.values).toEqual([{ path: "MessageType", value: "CIP Generic" }, { path: "ServiceCode", value: "16#0001" }, { path: "DestinationTag", value: "buf" }]);
  });
  it("exports Studio's Message data and imports it back", () => {
    const xml = exportL5X([...msg, ""].join("\n"), { fileName: "t.qsfc" }).text!;
    expect(xml).toContain('<Tag Name="m" TagType="Base" DataType="MESSAGE" ExternalAccess="Read/Write">');
    expect(xml).toContain('<MessageParameters MessageType="CIP Generic" ServiceCode="16#0001" DestinationTag="buf"/>');
    const back = importL5X(xml);
    expect(back.errors).toBe(0);
    expect(back.source).toContain("tag m : MESSAGE \"Read id\"\n  MessageType = 'CIP Generic'\n  ServiceCode = 16#0001\n  DestinationTag = 'buf'\n");
  });
  it("MODULE and MESSAGE are an Add-On Instruction's InOut parameters; a MODULE argument is a module's name", () => {
    const aoi = ["aoi Drv", "  inout Ref_Module : MODULE", "  inout Ref_Msg : MESSAGE", "  out Ok : BOOL", "  ladder Logic", "  rung Ref_Msg.DN ( Ok )", "end", "tag d : Drv", "tag m : MESSAGE", "ladder main", "rung [Drv d Rack1_Drive m]"];
    expect(errors(...aoi)).toEqual([]);
    expect(tagNames(...aoi)).toEqual(["d", "m"]);
    expect(exportL5X([...aoi, ""].join("\n"), { fileName: "t.qsfc" }).text).toContain('<Parameter Name="Ref_Module" TagType="Base" DataType="MODULE" Usage="InOut" Required="true" Visible="true"/>');
    expect(errors("tag x : MODULE", "st main", "  y := 1;")[0]).toMatch(/^E409 MODULE is the type of an Add-On Instruction's `inout` parameter/);
    expect(errors("aoi A", "  local m : MESSAGE", "  ladder Logic", "  rung EnableIn ( EnableOut )", "end", "st main", "  y := 1;")[0]).toMatch(/^E409 a MESSAGE is an `inout` parameter/);
  });
  it("a STRING's characters: s.DATA[i], a member's d.name.DATA[1] (SINTs)", () => {
    expect(errors("type S : STRING[4]", "type D", "  name : S", "end", "tag s : STRING", "tag d : D", "tag i : DINT", "tag c : SINT", "st main", "  c := s.DATA[i * 2 + 1];", "  c := d.name.DATA[1];", "  i := d.name.LEN;")).toEqual([]);
  });
});

import { Simulator } from "../../src/sim/index.js";

describe("AND / OR / XOR / NOT on integers: bit by bit (Logix)", () => {
  it("no E404 for declared integers; BOOLs stay BOOLs; the simulation combines the bits", () => {
    const src = ["tag a : DINT = 12", "tag b : DINT = 10", "tag o : DINT", "tag p : DINT", "tag n : DINT", "tag x : BOOL", "tag y : BOOL = 1", "st main", "  o := a AND b;", "  p := a OR b XOR 1;", "  n := NOT a;", "  x := y AND NOT x;", ""].join("\n");
    const r = compile(src, { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const s = new Simulator(r);
    s.scan();
    expect(["o", "p", "n", "x"].map((t) => s.valueOf(t)?.value)).toEqual([8, 15, -13, true]);
  });
  it("an undeclared tag in AND is still a BOOL", () => {
    expect(compile("st main\n  q := go AND ready;\n", { fileName: "t.qsfc" }).tags.map((t) => `${t.name}:${t.type}`).sort()).toEqual(["go:BOOL", "q:BOOL", "ready:BOOL"]);
  });
});
