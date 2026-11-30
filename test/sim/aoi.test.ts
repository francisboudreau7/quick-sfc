/**
 * Add-On Instructions in the simulation (Phase 6b-4): a call runs the instruction's Logic on its
 * instance, EnableIn takes the rung's power, local tags are held per instance and hidden, InOut
 * parameters act on the call's argument. Scan time is 100 ms.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";
import type { Value } from "../../src/st/expr.js";

const AOI = `aoi Seal "Start / stop with a seal-in, and a delayed output"
  in Start, Stop : BOOL
  out Run, Late : BOOL
  inout Count : DINT
  local Was : BOOL
  local T : TIMER
  ladder Logic
  rung | Start |  NOT Stop  ( Run )
       | Run   |
  rung Run [TON T 300ms] ( Late )
  rung Run  NOT Was  [Count := Count + 1]
  rung Run ( Was )
end
`;

const sim = (body: string) => {
  const r = compile(`program p\n${AOI}${body}`, { fileName: "p.qsfc" });
  const errors = r.diagnostics.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code} ${d.span.line} ${d.message}`).join("\n"));
  return new Simulator(r);
};
const v = (s: Simulator, path: string): Value | undefined => s.valueOf(path)?.value;

describe("aoi simulation (6b-4)", () => {
  const two = `tag s1 : Seal
tag s2 : Seal
tag n1 : DINT
tag n2 : DINT
ladder main
rung go [Seal s1 n1] ( q )
rung [Seal s2 n2]
`;
  it("runs the logic on each instance, with its own local tags", () => {
    const s = sim(two);
    s.setTag("go", true);
    s.setTag("s1.Start", true);
    s.scan();
    expect([v(s, "s1.Run"), v(s, "s2.Run"), v(s, "q")]).toEqual([true, false, true]);
    s.setTag("s1.Start", false);
    for (let i = 0; i < 4; i++) s.scan();
    expect([v(s, "s1.Run"), v(s, "s1.Late"), v(s, "n1"), v(s, "n2")]).toEqual([true, true, 1, 0]);
    s.setTag("s1.Stop", true);
    s.scan();
    expect([v(s, "s1.Run"), v(s, "s1.Late")]).toEqual([false, false]);
  });
  it("EnableIn false: EnableOut cleared, the logic doesn't run", () => {
    const s = sim(two);
    s.setTag("s1.Start", true);
    s.scan();
    expect([v(s, "s1.EnableIn"), v(s, "s1.EnableOut"), v(s, "s1.Run"), v(s, "q")]).toEqual([false, false, false, false]);
    expect([v(s, "s2.EnableIn"), v(s, "s2.EnableOut")]).toEqual([true, true]);
  });
  it("lists the parameters, not the local tags; inputs are the In parameters", () => {
    const s = sim(two);
    const names = s.tagList().map((t) => t.name);
    expect(names).toContain("s1.Start");
    expect(names).not.toContain("s1.Was");
    expect(names.filter((n) => n.startsWith("s1.T"))).toEqual([]);
    expect(s.tagList().filter((t) => t.name.startsWith("s1.") && t.input).map((t) => t.name)).toEqual(["s1.Start", "s1.Stop"]);
  });
  it("runs from ST, on an element of an array of instances", () => {
    const s = sim(`tag ks : ARRAY[0..1] OF Seal
tag i : DINT
tag n : DINT
st main
  ks[i].Start := TRUE;
  Seal(ks[i], n);
`);
    s.setTag("i", 1);
    s.scan();
    expect([v(s, "ks[1].Run"), v(s, "ks[0].Run"), v(s, "n")]).toEqual([true, false, 1]);
  });
});

import { readFileSync } from "node:fs";
import { importL5X } from "../../src/import/index.js";

describe("aoi simulation: tp19's GEMMA", () => {
  it("the imported machine runs: GEMMA's first scan sets A1_Idle (Gemma_FS starts off)", () => {
    const src = importL5X(readFileSync("testpack/tp19_udt_machine.L5X", "utf8")).source;
    const s = new Simulator(compile(src, { fileName: "Machine.qsfc" }));
    for (let i = 0; i < 3; i++) s.scan();
    expect(v(s, "Gma.A1_Idle")).toBe(true);
    expect(s.tagList().some((t) => t.name === "Gma.Gemma_FS")).toBe(false);
  });
});
