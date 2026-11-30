import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { renderLadderSvg } from "../../src/render/ladder.js";

const draw = (src: string) => {
  const r = compile(src, { fileName: "t.qsfc" });
  const node = r.routines[0]!.node;
  if (node.kind !== "ladder") throw new Error("not ladder");
  return renderLadderSvg(node.rungs, node.rungs.map((g) => g.span.line), { name: "main" });
};

describe("ladder drawing (Phase 5b)", () => {
  const svg = draw(
    [
      "ladder main",
      'rung | start_btn |  NOT stop_btn  ( motor )  "Seal-in"',
      "     | motor     |",
      "rung part_in  [TON t1 2s]",
      "rung t1.DN  (L lamp)",
      "rung XIC(a)[XIO(b),XIC(c)]OTE(d);",
      "",
    ].join("\n"),
  );

  it("draws every rung with its number, comment, contacts, coils and boxes", () => {
    expect(svg).toContain('aria-label="Ladder diagram of main"');
    expect((svg.match(/class="qsfc-rung"/g) ?? []).length).toBe(4);
    expect(svg).toContain(">Seal-in</text>");
    expect((svg.match(/ld-contact/g) ?? []).length).toBe(8); // start_btn motor stop_btn part_in t1.DN a b c
    expect(svg).toContain('<text class="ld-q" ');
    expect(svg).toContain(">TON t1</text>");
    expect(svg).toContain("PRE <tspan class=\"ld-val\">2000 ms</tspan>");
  });

  it("links each part to its place in the text", () => {
    expect(svg).toMatch(/class="ld-part ld-coil" data-line="2" data-col="\d+"/);
    expect(svg).toMatch(/class="qsfc-rung" data-rung="0" data-from="2" data-to="2"/);
  });

  it("draws Studio's own text read back", () => {
    expect(svg).toContain(">d</text>");
  });

  it("says so when there is no rung", () => {
    expect(draw("ladder main\n")).toContain("No rung yet");
  });
});
