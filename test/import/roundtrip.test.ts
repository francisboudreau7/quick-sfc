import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exportL5X } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";

const files = [
  ...readdirSync("testpack").filter((f) => f.endsWith(".qsfc")).map((f) => `testpack/${f}`),
  ...readdirSync("test/fixtures").filter((f) => f.endsWith(".qsfc") && !f.startsWith("invalid")).map((f) => `test/fixtures/${f}`),
];
const date = new Date(2026, 0, 1);
/**
 * A Program export refers to the cards by name only (6d): the `module` lines can't come back
 * from it, so the references to the declared cards are left out of the comparison.
 */
const withoutCards = (text: string, source: string): string => {
  const cards = [...source.matchAll(/^module\s+(\w+)/gm)].map((m) => m[1]!);
  return cards.reduce((t, c) => t.replace(`<Module Use="Reference" Name="${c}">\r\n</Module>\r\n`, ""), text);
};

describe("export → import → export gives the same L5X", () => {
  for (const file of files) {
    it(file, () => {
      const fileName = file.replace(/^.*\//, "");
      const source = readFileSync(file, "utf8");
      const first = exportL5X(source, { fileName, exportDate: date });
      expect(first.text, JSON.stringify(first.diagnostics)).toBeDefined();
      const imported = importL5X(first.text!);
      expect(imported.error).toBeUndefined();
      expect(imported.errors, imported.source).toBe(0);
      const second = exportL5X(imported.source, { fileName, exportDate: date });
      expect(second.text, imported.source).toBe(withoutCards(first.text!, source));
      expect(imported.notes.filter((n) => n.level === "warning")).toEqual([]);
    });
  }
});
