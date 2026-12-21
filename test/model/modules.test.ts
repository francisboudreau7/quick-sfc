/** I/O modules (Phase 6d): `module` lines, the checks of the `io` points, the export's references. */
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { parse } from "../../src/parse/index.js";
import { cardsNeeded, localAddress } from "../../src/model/modules.js";
import { importL5X } from "../../src/import/index.js";

const chart = ["sfc seq", "init idle", "-- start_btn", "step run", "  lamp [:=] 1;", "-- NOT start_btn -> idle", ""];
const codes = (lines: string[]) =>
  compile([...lines, ...chart].join("\n"), { fileName: "t.qsfc" }).diagnostics
    .filter((d) => /^(E10[17]|E42[78]|W406)$/.test(d.code))
    .map((d) => `${d.span.line}:${d.span.col} ${d.code} ${d.message}`);

describe("module lines (6d)", () => {
  it("reads name, catalog, slot and description", () => {
    const { program, diagnostics } = parse(['module Discrete_IO  1769-iq16  slot 1  "Boutons"', "module Relays 1769-OW8 slot 2", ...chart].join("\n"));
    expect(diagnostics).toEqual([]);
    expect(program.modules?.map((m) => [m.name.text, m.catalog.text, m.slot, m.description])).toEqual([
      ["Discrete_IO", "1769-IQ16", 1, "Boutons"],
      ["Relays", "1769-OW8", 2, undefined],
    ]);
    expect(cardsNeeded(program.modules)).toBe("Discrete_IO (1769-IQ16, slot 1), Relays (1769-OW8, slot 2)");
  });

  it("a malformed line is E107; `module := 1;` stays ST", () => {
    expect(codes(["module Discrete_IO 1769-IQ16"])).toEqual([
      "1:1 E107 a `module` line needs a name, a catalog number and a slot",
    ]);
    expect(parse(["st main", "  module := 1;", ""].join("\n")).program.modules).toBeUndefined();
  });

  it("slot 0 is refused for CompactLogix cards only: a ControlLogix controller sits in any slot", () => {
    expect(codes(["module A 1769-IQ16 slot 0", "module B 5069-IB16 slot 1"])).toEqual(["1:25 E427 slot 0 is a CompactLogix controller's: its I/O cards start at slot 1"]);
    expect(codes(["module A 1756-IB16 slot 0", "io", "  go Local:0:I.Data.1", "end"])).toEqual([]);
  });

  it("checks the io points against the cards", () => {
    expect(codes([
      "module Discrete_IO 1769-IQ16 slot 1", "module Relays 1769-OW8 slot 2", "module Dup 1769-OB16 slot 2", "module Relays 1769-OB16 slot 3",
      "io", "  start_btn Local:1:I.Data.0", "  bad_bit Local:1:I.Data.16", "  wrong_dir Local:1:O.Data.0", "  lamp Local:2:O.Data.3", "  nowhere Local:5:I.Data.0", "  other Local:9:I.Ch0Data", "end",
    ])).toEqual([
      "3:27 E427 slot 2 already holds `Relays` (line 2)",
      "4:8 E427 module `Relays` is already declared (line 2)",
      "7:11 E428 `Discrete_IO` (1769-IQ16, 16 DC inputs) has points 0 to 15: `Local:1:I.Data.16` is past them",
      "8:13 E428 `Discrete_IO` (1769-IQ16, 16 DC inputs) has no outputs: `Local:1:O.Data.0`",
      "10:11 W406 no `module` line for slot 5 (the modules are in slots 1, 2, 3)",
      "11:9 W406 no `module` line for slot 9 (the modules are in slots 1, 2, 3)",
    ]);
  });

  it("without module lines, io points are not checked; an unknown card is accepted", () => {
    expect(codes(["io", "  start_btn Local:7:I.Data.40", "end"])).toEqual([]);
    expect(codes(["module Weigh 1769-WEIGH slot 4", "io", "  start_btn Local:4:I.Data.40", "end"])).toEqual([]);
  });

  it("an address names its slot", () => {
    expect(localAddress("Local:3:O.Data.7")).toEqual({ slot: 3, dir: "O", bit: 7 });
    expect(localAddress("Local:3:I.Ch0Data")).toEqual({ slot: 3, dir: "I" });
    expect(localAddress("Rack1:I.Data.0")).toBeUndefined();
  });

  it("the export refers to the card at a used slot by its name, and to Local", () => {
    const r = exportL5X(["module Discrete_IO 1769-IQ16 slot 1", "module Spare 1769-OB16 slot 3", "io", "  start_btn Local:1:I.Data.0", "end", ...chart].join("\n"), { fileName: "t.qsfc" });
    expect(r.text?.split(/\r?\n/).filter((l) => l.includes("<Module "))).toEqual([
      '<Module Use="Reference" Name="Discrete_IO">',
      '<Module Use="Reference" Name="Local">',
    ]);
  });
});

describe("import of a controller's I/O configuration (6d)", () => {
  // the shape of Studio's Controller export (Rockwell's L5X reference; no real export with cards at hand)
  const MODULES = [
    '<Modules Use="Context">',
    '<Module Name="Local" CatalogNumber="1769-L33ER" Vendor="1" ProductType="14" ProductCode="149" Major="35" Minor="11" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="true">',
    '<EKey State="Disabled"/>',
    '<Ports><Port Id="1" Address="0" Type="Compact" Upstream="false"><Bus Size="3"/></Port></Ports>',
    "</Module>",
    '<Module Name="Discrete_IO" CatalogNumber="1769-IQ16" Vendor="1" ProductType="7" ProductCode="4" Major="1" Minor="1" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="false">',
    '<Description><![CDATA[Boutons]]></Description>',
    '<EKey State="CompatibleModule"/>',
    '<Ports><Port Id="1" Address="1" Type="Compact" Upstream="true"/></Ports>',
    "</Module>",
    '<Module Name="Relays" CatalogNumber="1769-OW8" Vendor="1" ProductType="7" ProductCode="9" Major="1" Minor="1" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="false">',
    '<Ports><Port Id="1" Address="2" Type="Compact" Upstream="true"/></Ports>',
    "</Module>",
    '<Module Name="Drive" CatalogNumber="ETHERNET-MODULE" Vendor="1" ProductType="0" ProductCode="18" Major="1" Minor="1" ParentModule="Local" ParentModPortId="2" Inhibited="false" MajorFault="false">',
    '<Ports><Port Id="2" Address="192.168.1.99" Type="Ethernet" Upstream="true"/></Ports>',
    "</Module>",
    "</Modules>",
  ].join("\n");

  it("the local cards become module lines; the controller and other modules are left out", () => {
    const src = ["io", "  start_btn Local:1:I.Data.0", "  lamp Local:2:O.Data.3", "end", ...chart].join("\n");
    const xml = exportL5X(src, { fileName: "t.qsfc" }).text!.replace(/<Modules Use="Context">[\s\S]*?<\/Modules>/, MODULES).replace('TargetType="Program"', 'TargetType="Controller"');
    const r = importL5X(xml);
    const lines = r.source.split("\n");
    expect(lines.filter((l) => l.startsWith("module "))).toEqual([
      'module Discrete_IO  1769-IQ16  slot 1  "Boutons"',
      "module Relays  1769-OW8  slot 2",
    ]);
    expect(lines.indexOf("module Relays  1769-OW8  slot 2")).toBeLessThan(lines.indexOf("io"));
    expect(r.notes.map((n) => n.text)).toEqual(expect.arrayContaining([
      "2 I/O cards of the local chassis kept as `module` lines",
      "1 module not in the local chassis left out (Drive): qSFC declares local cards only",
    ]));
    expect(compile(r.source).diagnostics.filter((d) => /^(E42[78]|W406)$/.test(d.code))).toEqual([]);
    // and the export refers to them by name again
    const back = exportL5X(r.source, { fileName: "t.qsfc" }).text!;
    expect(back).toContain('<Module Use="Reference" Name="Discrete_IO">');
    expect(back).toContain('<Module Use="Reference" Name="Relays">');
  });
});
