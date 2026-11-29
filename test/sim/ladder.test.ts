import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";

const sim = (...lines: string[]) => new Simulator(compile(["ladder main", ...lines, ""].join("\n"), { fileName: "t.qsfc" }));
const tag = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;
const scans = (s: Simulator, n: number) => {
  for (let i = 0; i < n; i++) s.scan();
};

describe("ladder simulation (Phase 5c)", () => {
  it("seal-in: start latches the motor through its own contact, stop drops it", () => {
    const s = sim("rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |");
    expect(s.tagList().filter((t) => t.input).map((t) => t.name).sort()).toEqual(["start_btn", "stop_btn"]);
    s.scan();
    expect(tag(s, "motor")).toBe(false);
    s.pulse("start_btn");
    s.scan();
    expect(tag(s, "motor")).toBe(true);
    scans(s, 3);
    expect(tag(s, "motor")).toBe(true); // held by its own contact
    s.pulse("stop_btn");
    s.scan();
    expect(tag(s, "motor")).toBe(false);
  });

  it("TON: done after its preset, reset when the power goes", () => {
    const s = sim("rung part_in  [TON t1 300ms]", "rung t1.DN  (L lamp)", "rung reset_btn  | (U lamp)", "                | [RES t1]");
    s.setTag("part_in", true);
    scans(s, 2);
    expect(tag(s, "lamp")).toBe(false);
    scans(s, 2);
    expect(tag(s, "lamp")).toBe(true); // 300 ms, then the next rung sees DN
    s.setTag("part_in", false);
    s.scan();
    expect(tag(s, "lamp")).toBe(true); // latched
    s.pulse("reset_btn");
    s.scan();
    expect(tag(s, "lamp")).toBe(false);
  });

  it("CTU counts rising edges; rising + :=; a ladder main calls an SFC", () => {
    const s = new Simulator(
      compile(
        ["ladder main", "rung part  [CTU c1 2]", "rung rising part  [n := n + 1]", "rung [call seq]", "", "sfc seq", "init idle", "-- c1.DN", "step full", "-- FALSE -> idle", ""].join("\n"),
        { fileName: "t.qsfc" },
      ),
    );
    for (let i = 0; i < 2; i++) {
      s.setTag("part", true);
      scans(s, 2);
      s.setTag("part", false);
      scans(s, 2);
    }
    expect(tag(s, "c1")).toBe(2);
    expect(tag(s, "n")).toBe(2);
    expect(s.stepList().find((x) => x.active)?.name).toBe("full");
  });

  it("gives the drawing the state of every part", () => {
    const s = sim("rung a  NOT b  ( out )");
    s.setTag("a", true);
    s.scan();
    // parts in order: the rung, a, NOT b, ( out )
    expect(s.ladderState("main")[0]).toEqual([{ power: true }, { closed: true, power: true }, { closed: true, power: true }, { power: true }]);
  });
});
