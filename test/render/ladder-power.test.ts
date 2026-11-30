/**
 * Phase 5f (W1): the ladder drawing while simulating. Random rungs (test/app/rung-gen.ts), in bars,
 * at random inputs: every lit wire connects back to the left rail through lit wires, and a rung
 * whose output has power has a lit wire to the right rail.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";
import { ladderRoutineSvg } from "../../src/render/ladder.js";
import { rungInBars } from "../../app/ladder-edit.js";
import { generator } from "../app/rung-gen.js";

const ATOMS = ["a", "b", "c", "d", "e"];

type Seg = { x1: number; y1: number; x2: number; y2: number };
/** The wires (`ld-w`, M x y H x2 / V y2) of a drawing: the lit ones (`ld-p`), or the others. */
function wires(svg: string, lit: boolean): Seg[] {
  const out: Seg[] = [];
  const re = lit ? /<path class="ld-w ld-p" d="([^"]+)"\/>/g : /<path class="ld-w" d="([^"]+)"\/>/g;
  for (const m of svg.matchAll(re)) {
    for (const p of m[1]!.matchAll(/M([\d.]+) ([\d.]+)([HV])([\d.]+)/g)) {
      const x = Number(p[1]);
      const y = Number(p[2]);
      const v = Number(p[4]);
      out.push(p[3] === "H" ? { x1: Math.min(x, v), y1: y, x2: Math.max(x, v), y2: y } : { x1: x, y1: Math.min(y, v), x2: x, y2: Math.max(y, v) });
    }
  }
  return out;
}
const litWires = (svg: string) => wires(svg, true);
const on = (s: Seg, x: number, y: number) => x >= s.x1 - 0.6 && x <= s.x2 + 0.6 && y >= s.y1 - 0.6 && y <= s.y2 + 0.6;
const touch = (a: Seg, b: Seg) => on(a, b.x1, b.y1) || on(a, b.x2, b.y2) || on(b, a.x1, a.y1) || on(b, a.x2, a.y2);

/**
 * Lit wires not connected to the left rail (x = 44): through touching wires, or across a part
 * (contact, coil, box) between two lit wires on the same line with no unlit wire between them.
 */
function floating(segs: Seg[], dark: Seg[]): Seg[] {
  const across = (a: Seg, b: Seg): boolean => {
    if (a.y1 !== a.y2 || b.y1 !== b.y2 || Math.abs(a.y1 - b.y1) > 0.6) return false;
    const [l, r] = a.x2 <= b.x1 ? [a, b] : b.x2 <= a.x1 ? [b, a] : [a, b];
    if (l.x2 > r.x1) return false;
    return !dark.some((d) => d.y1 === d.y2 && Math.abs(d.y1 - l.y1) < 0.6 && d.x1 < r.x1 - 0.6 && d.x2 > l.x2 + 0.6);
  };
  const reached = new Set<number>();
  const todo: number[] = [];
  segs.forEach((s, i) => {
    if (Math.abs(s.x1 - 44) < 0.6) {
      reached.add(i);
      todo.push(i);
    }
  });
  while (todo.length) {
    const i = todo.pop()!;
    segs.forEach((s, j) => {
      if (!reached.has(j) && (touch(segs[i]!, s) || across(segs[i]!, s))) {
        reached.add(j);
        todo.push(j);
      }
    });
  }
  return segs.filter((_, i) => !reached.has(i));
}

describe("the ladder drawing while simulating: random rungs", () => {
  for (const [name, seed, count, depth, out] of [["shallow", 5, 60, 4, false], ["deep", 19, 30, 7, false], ["output branch", 23, 40, 4, true]] as const) {
    it(`${name}: every lit wire leads back to the left rail`, () => {
      const g = generator(seed, ATOMS);
      const failures: string[] = [];
      let checked = 0;
      for (let i = 0; i < count; i++) {
        const cond = g.text(g.gen(1 + Math.floor(g.rnd() * depth)), "top");
        const logic = out ? [`rung ${cond}  | ( q )`, `${" ".repeat(7 + cond.length)}| x  ( r )`] : [`rung ${cond}  ( q )`];
        const bars = rungInBars(logic) ?? logic;
        const src = ["ladder main", ...bars, ""].join("\n");
        const r = compile(src, { fileName: "t.qsfc" });
        if (r.diagnostics.some((d) => d.severity === "error")) continue;
        const node = r.routines[0]!.node;
        if (node.kind !== "ladder") continue;
        for (let k = 0; k < 3; k++) {
          const s = new Simulator(r);
          for (const a of [...ATOMS, "x"]) if (s.isInput(a)) s.setTag(a, g.rnd() < 0.5);
          if (s.isInput("n")) s.setTag("n", 2 + Math.floor(g.rnd() * 5));
          s.scan();
          const svg = ladderRoutineSvg(node.rungs, bars.length + 1, {
            sim: { rungs: s.ladderState("main"), isInput: (t) => s.isInput(t), ran: true, power: true, value: (p) => s.valueOf(p)?.value },
          });
          checked++;
          const lit = litWires(svg);
          const loose = floating(lit, wires(svg, false));
          if (loose.length) failures.push(`${bars.join("\n")}\n  ${loose.length} lit wire(s) not connected: ${JSON.stringify(loose[0])}`);
          const qOn = s.tagList().find((t) => t.name === "q")?.value === true;
          if (qOn && !lit.some((w) => w.x2 > 400)) failures.push(`${bars.join("\n")}\n  q has power but no lit wire reaches the right`);
        }
      }
      expect(failures.slice(0, 3)).toEqual([]);
      expect(checked).toBeGreaterThan(count);
    });
  }

  it("power lines off: no wire lit; not simulating: no wire lit", () => {
    const src = "ladder main\nrung a  NOT b  ( q )\n";
    const r = compile(src, { fileName: "t.qsfc" });
    const node = r.routines[0]!.node;
    if (node.kind !== "ladder") throw new Error("ladder");
    const s = new Simulator(r);
    s.setTag("a", true);
    s.scan();
    const base = { rungs: s.ladderState("main"), isInput: (t: string) => s.isInput(t), ran: true };
    expect(litWires(ladderRoutineSvg(node.rungs, 2, { sim: { ...base, power: true } })).length).toBeGreaterThan(2);
    expect(litWires(ladderRoutineSvg(node.rungs, 2, { sim: { ...base, power: false } }))).toEqual([]);
    expect(litWires(ladderRoutineSvg(node.rungs, 2))).toEqual([]);
  });
});

describe("values in the ladder drawing (Phase 5f-b)", () => {
  it("a box that writes a tag shows its value; a timer its PRE and ACC", () => {
    const src = "ladder main\nrung go  [speed := 1500]\nrung go  [TON t1 1s]\n";
    const r = compile(src, { fileName: "t.qsfc" });
    const node = r.routines[0]!.node;
    if (node.kind !== "ladder") throw new Error("ladder");
    const s = new Simulator(r);
    s.setTag("go", true);
    s.scan();
    s.scan();
    const svg = ladderRoutineSvg(node.rungs, 3, { sim: { rungs: s.ladderState("main"), isInput: (t) => s.isInput(t), ran: true, power: true, value: (p) => s.valueOf(p)?.value } });
    expect(svg).toContain(">speed = 1500</text>");
    expect(svg).toContain("PRE <tspan class=\"ld-val\">1000 ms</tspan>");
    expect(svg).toContain("ACC <tspan class=\"ld-val ld-acc\">100 ms</tspan>");
    expect(svg).toMatch(/class="ld-bit ld-biton"[^>]*>EN</);
  });
});
