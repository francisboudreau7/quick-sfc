import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { EXAMPLES, findExample } from "../../app/examples.js";

describe("Help → Examples", () => {
  for (const ex of EXAMPLES) {
    it(`${ex.label}: no errors or warnings, exports`, () => {
      const r = compile(ex.source, { fileName: ex.fileName });
      expect(r.diagnostics.map((d) => `${d.span.line}:${d.code} ${d.message}`)).toEqual([]);
      expect(exportL5X(ex.source, { fileName: ex.fileName }).text).toBeDefined();
    });
  }

  it("ids and file names are unique", () => {
    expect(new Set(EXAMPLES.map((e) => e.id)).size).toBe(EXAMPLES.length);
    expect(new Set(EXAMPLES.map((e) => e.fileName)).size).toBe(EXAMPLES.length);
    expect(findExample("start-stop")?.label).toBe("Start / stop");
    expect(findExample("nope")).toBeUndefined();
  });
});

describe("Examples run in the simulation", () => {
  for (const ex of EXAMPLES) {
    it(`${ex.label}: 50 scans without a crash`, async () => {
      const { Simulator } = await import("../../src/sim/index.js");
      const s = new Simulator(compile(ex.source, { fileName: ex.fileName }));
      for (const t of s.tagList().filter((x) => x.input && x.type === "BOOL")) s.setTag(t.name, true);
      for (let i = 0; i < 50; i++) s.scan();
      expect(s.scans).toBe(50);
    });
  }
});

describe("Examples: their tests pass", () => {
  for (const ex of EXAMPLES.filter((e) => /^test "/m.test(e.source))) {
    it(ex.label, async () => {
      const { runAllTests } = await import("../../src/sim/tests.js");
      const results = runAllTests(compile(ex.source, { fileName: ex.fileName }));
      expect(results.length).toBeGreaterThan(1);
      expect(results.filter((r) => !r.ok)).toEqual([]);
    });
  }
});
