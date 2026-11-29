import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { LADDER_SNIPPETS } from "../../app/snippets.js";

describe("ladder snippets (autocomplete in a ladder routine)", () => {
  for (const def of LADDER_SNIPPETS) {
    it(`${def.label}: its default text compiles without errors`, () => {
      const text = def.lines.map((l) => l.replace(/\$\{([^}]*)\}/g, "$1")).join("\n");
      const src = ["ladder main", text, "", "sfc routine", "init a", "-- go -> a", ""].join("\n");
      const errors = compile(src, { fileName: "t.qsfc" }).diagnostics.filter((d) => d.severity === "error");
      expect(errors.map((d) => `${d.span.line}:${d.code} ${d.message}`)).toEqual([]);
    });
  }
});
