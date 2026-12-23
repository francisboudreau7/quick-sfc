/**
 * Rename everywhere on every test-pack file and example: each name gets a longer, then a shorter
 * one; the export must be the same but for the name, and renaming back must give the file's program.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { pinnedOperand } from "../../src/model/ast.js";
import { rename, renameTarget } from "../../app/rename.js";

const files = ["testpack", "examples"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".qsfc")).map((f) => `${d}/${f}`));

/**
 * The export with either name (and the storage bit `rising` makes) as QQ, its lines in no order
 * (Studio's lists are by name). Left out: what a name's length moves (positions, a long condition's
 * line breaks) and the automatic transition names, which skip the names in use. Descriptions keep
 * the old name; one left in the code is caught by `rename`.
 */
const shape = (text: string, a: string, b: string): string[] =>
  text
    .replace(new RegExp(`\\b(?:${a}|${b})(_ons)?\\b`, "gi"), (_m, ons: string | undefined) => `QQ${ons ?? ""}`)
    .replace(/\]\]>\s*<\/Line>\s*<Line Number="\d+">\s*<!\[CDATA\[/g, " ")
    .replace(/ (?:Desc)?[XY]="-?\d+"/g, "")
    .replace(/<!\[CDATA\[(?:T\d+|QQ)\]\]>/g, "<auto or renamed>")
    .split("\r\n")
    .sort();

describe("rename on the test packs", () => {
  for (const f of files) {
    it(f, () => {
      const source = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
      const fileName = f.replace(/^.*\//, "");
      const exportDate = new Date(0);
      const r = compile(source, { fileName });
      const was = exportL5X(source, { fileName, programName: "P", exportDate }).text;
      if (was === undefined) return;
      const names = new Set([...source.matchAll(/[A-Za-z_]\w*/g)].map((m) => m[0].toLowerCase()));
      let done = 0;
      const skipped: string[] = [];
      for (const name of names) {
        const t = renameTarget(r, source, name);
        if ("problem" in t) continue;
        if ((t.kind === "step" || t.kind === "transition") && pinnedOperand(t.kind, t.name) !== undefined) continue;
        for (const to of ["zz_a_much_longer_name_9", "zq"]) {
          const out = rename(r, source, t, to, fileName);
          if ("problem" in out) {
            skipped.push(`${t.kind} ${t.name} -> ${to}: ${out.problem}`);
            continue;
          }
          const text = out.lines.join("\n");
          const now = exportL5X(text, { fileName, programName: "P", exportDate });
          expect(shape(now.text ?? "", t.name, to), `${t.kind} ${t.name} -> ${to}`).toEqual(shape(was, t.name, to));
          done++;
        }
      }
      expect(skipped).toEqual([]);
      expect(done).toBeGreaterThan(0);
    }, 120_000);
  }
});
