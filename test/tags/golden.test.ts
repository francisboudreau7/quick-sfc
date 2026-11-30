/**
 * Phase 5.5a safety net: the full tag analysis (tags, diagnostics, calls, outside operands) of every
 * qSFC source in the repo, compared with a stored snapshot. A refactor of src/tags/analyze.ts must
 * leave every snapshot unchanged; a deliberate change updates them (`vitest -u`) and the diff shows
 * what moved.
 *
 * Sources: the test packs (their .qsfc and their L5X imported), the test fixtures, examples/, the
 * Examples menu, every Help example (lessons, reference, problems: the problems' examples cover
 * most diagnostics) and random ladder rungs (test/app/rung-gen.ts).
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "../../src/parse/index.js";
import { analyzeTags } from "../../src/tags/analyze.js";
import { importL5X } from "../../src/import/index.js";
import { EXAMPLES } from "../../app/examples.js";
import { LESSONS, REFERENCE } from "../../app/help/content.js";
import { PROBLEM_GROUPS } from "../../app/help/problems.js";
import { rungInBars } from "../../app/ladder-edit.js";
import { generator } from "../app/rung-gen.js";

const dir = (d: string, ext: string) =>
  readdirSync(d)
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => `${d}/${f}`);

const sources: Array<[string, string]> = [
  ...dir("testpack", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("testpack", ".L5X").map((f): [string, string] => [`${f} (imported)`, importL5X(readFileSync(f, "utf8")).source]),
  ...dir("test/fixtures", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("examples", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...EXAMPLES.map((e, i): [string, string] => [`Examples menu ${i}`, e.source]),
  ...LESSONS.map((l): [string, string] => [`lesson ${l.id}`, l.example]),
  ...REFERENCE.flatMap((r): Array<[string, string]> => (r.example ? [[`reference ${r.id}`, r.example]] : [])),
  ...PROBLEM_GROUPS.flatMap((g) => g.items.map((p): [string, string] => [`problem ${p.code}`, p.example])),
];

// random rungs, in logic and in bars, with a branch of outputs half the time
{
  const g = generator(31, ["a", "b", "c", "d", "e"]);
  const rungs: string[] = [];
  for (let i = 0; i < 80; i++) {
    const cond = g.text(g.gen(1 + Math.floor(g.rnd() * 5)), "top");
    const logic = i % 2 ? [`rung ${cond}  | ( q${i} )`, `${" ".repeat(7 + cond.length)}| [n := n + ${i}]`] : [`rung ${cond}  ( q${i} )`];
    rungs.push(...(i % 3 ? (rungInBars(logic) ?? logic) : logic));
  }
  sources.push(["random rungs", ["ladder main", ...rungs, ""].join("\n")]);
}

describe("tag analysis: golden snapshots (Phase 5.5a)", () => {
  it("covers enough sources", () => {
    expect(sources.length).toBeGreaterThan(150);
  });
  for (const [name, source] of sources) {
    it(name, async () => {
      const result = analyzeTags(parse(source).program);
      const file = `__golden__/${name.replace(/[^\w.-]+/g, "_")}.json`;
      await expect(JSON.stringify(result, null, 1)).toMatchFileSnapshot(file);
    });
  }
});
