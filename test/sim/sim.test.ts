import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";

const sim = (src: string) => {
  const r = compile(src, { fileName: "t.qsfc" });
  if (!r.graph && !r.routines.some((x) => x.graph)) throw new Error(JSON.stringify(r.diagnostics));
  return new Simulator(r);
};
const active = (s: Simulator) => s.stepList().filter((x) => x.active).map((x) => x.name);
const tag = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;
const scans = (s: Simulator, n: number) => {
  for (let i = 0; i < n; i++) s.scan();
};

const TANK = [
  "init idle",
  "-- start_btn",
  "step fill 1s",
  "  on valve",
  "-- fill.done",
  "step check",
  "select",
  "  -- level_ok",
  "  step mix 500ms",
  "    on mixer",
  "  -- mix.done -> idle",
  "|",
  "  -- else",
  "  step alarm",
  "    set alarm_lamp",
  "  -- ack_btn -> idle",
  "end",
  "",
].join("\n");

describe("simulation: one step forward per scan, like the PLC", () => {
  it("runs the tank: inputs, step timers, [:=] reset on the last scan, the else leg", () => {
    const s = sim(TANK);
    s.scan();
    expect(active(s)).toEqual(["idle"]);
    expect(s.tagList().filter((t) => t.input).map((t) => t.name).sort()).toEqual(["ack_btn", "level_ok", "start_btn"]);
    s.setTag("start_btn", true);
    s.scan(); // idle -> fill
    expect(active(s)).toEqual(["fill"]);
    s.setTag("start_btn", false);
    s.scan(); // fill's first scan
    expect(tag(s, "valve")).toBe(true);
    scans(s, 10); // 1 s
    expect(active(s)).toEqual(["check"]);
    expect(tag(s, "valve")).toBe(false); // [:=]: back to 0 when fill ended
    s.scan(); // check -> else leg (level_ok is 0)
    expect(active(s)).toEqual(["alarm"]);
    s.scan();
    expect(tag(s, "alarm_lamp")).toBe(true);
    expect(s.trace.some((e) => e.kind === "fire" && e.text.includes("check → alarm") && e.text.includes("-- else fires"))).toBe(true);
  });

  it("parallel: both legs start; the transition after end waits for both", () => {
    const s = sim("init a\n-- go\nparallel\n  step b\n  -- x\n  step b2\n|\n  step c\nend\n-- TRUE -> a\n");
    s.setTag("go", true);
    scans(s, 2);
    expect(active(s).sort()).toEqual(["b", "c"]);
    scans(s, 3);
    expect(active(s).sort()).toEqual(["b", "c"]);
    s.setTag("x", true);
    s.scan(); // b -> b2
    expect(active(s).sort()).toEqual(["b2", "c"]);
    s.scan(); // both legs done -> a
    expect(active(s)).toEqual(["a"]);
  });

  it("qualifiers: S runs on after its step until an R action, P once, L limited, D delayed", () => {
    const s = sim("init a\n  S\n    lock := 1;\n  P\n    n := n + 1;\n  L 300ms\n    horn [:=] 1;\n  D 200ms\n    light [:=] 1;\n-- go\nstep b\n  R\n    lock := 0;\n-- back -> a\n");
    s.scan();
    expect(tag(s, "lock")).toBe(true);
    expect(tag(s, "n")).toBe(1);
    expect(tag(s, "horn")).toBe(true);
    expect(tag(s, "light")).toBe(false);
    scans(s, 3);
    expect(tag(s, "n")).toBe(1);
    expect(tag(s, "horn")).toBe(false);
    expect(tag(s, "light")).toBe(true);
    s.setTag("go", true);
    scans(s, 2); // a -> b; lock still 1 (stored) until b's R runs
    s.setTag("go", false);
    expect(active(s)).toEqual(["b"]);
    s.scan();
    expect(tag(s, "lock")).toBe(false);
  });

  it("an ST main routine calls the SFC; IF works; other statements are skipped with a note", () => {
    const s = sim("st main\n  call seq;\n  IF seq_run.X THEN lamp := 1; ELSE lamp := 0; END_IF;\n  TON(t1, x, 0);\n\nsfc seq\ninit seq_idle\n-- go\nstep seq_run\n-- stop -> seq_idle\n");
    s.setTag("go", true);
    scans(s, 3);
    expect(active(s)).toEqual(["seq_run"]);
    expect(tag(s, "lamp")).toBe(true);
    expect(s.trace.filter((e) => e.kind === "note").map((e) => e.text)).toEqual(["line 4: `TON(t1, x, 0);` is not simulated yet (skipped)"]);
  });

  it("FOR, WHILE, REPEAT, EXIT and RETURN run within the scan (Phase 6c)", () => {
    const s = sim(
      [
        "st main",
        "  sum := 0;",
        "  FOR i := 1 TO 5 DO sum := sum + i; END_FOR;",
        "  n := 0;",
        "  WHILE n < 3 DO n := n + 1; END_WHILE;",
        "  r := 0;",
        "  REPEAT r := r + 10; UNTIL r >= 25 END_REPEAT;",
        "  k := 0;",
        "  FOR j := 10 TO 1 BY -3 DO",
        "    k := k + 1;",
        "    IF k = 3 THEN EXIT; END_IF;",
        "  END_FOR;",
        "  done := 1;",
        "  RETURN;",
        "  late := 1;",
        "",
        "sfc seq",
        "init idle",
        "-- go",
        "step b",
        "-- stop -> idle",
        "",
      ].join("\n"),
    );
    s.scan();
    expect([tag(s, "sum"), tag(s, "i"), tag(s, "n"), tag(s, "r"), tag(s, "k"), tag(s, "j")]).toEqual([15, 6, 3, 30, 3, 4]);
    expect(tag(s, "done")).toBe(true);
    expect(tag(s, "late")).toBe(false);
    expect(s.trace.filter((e) => e.kind === "note")).toEqual([]);
  });

  it("Logix ST's functions (Phase 6c): ABS keeps a DINT whole, the others compute in REAL", () => {
    const s = sim(
      [
        "tag d : DINT = -7",
        "tag r : REAL = 2.5",
        "st main",
        "  a := ABS(d);",
        "  t := TRUNC(-r) + ABS(-1.5);",
        "  q := SQRT(16.0) + SQRT(-9.0);",
        "  g := DEG(RAD(90.0));",
        "  s := SIN(RAD(30.0)) + COS(0.0) + TAN(0.0) + ATAN(1.0) * 4.0;",
        "  l := LOG(1000.0) + LN(1.0);",
        "  half := ABS(d) / 2;",
        "  cut := TRUNC(7.5) / 2 + 0.0;",
        "",
        "sfc seq",
        "init idle",
        "-- go",
        "step b",
        "-- stop -> idle",
        "",
      ].join("\n"),
    );
    s.scan();
    expect(tag(s, "a")).toBe(7);
    expect(tag(s, "t")).toBeCloseTo(-0.5);
    expect(tag(s, "q")).toBe(7);
    expect(tag(s, "g")).toBeCloseTo(90);
    expect(tag(s, "s")).toBeCloseTo(0.5 + 1 + 0 + Math.PI);
    expect(tag(s, "l")).toBeCloseTo(3);
    expect(tag(s, "half")).toBe(3);
    expect(tag(s, "cut")).toBe(3);
  });

  describe("Logix's ST timers, counter and one-shots (Phase 6c)", () => {
    const chart = ["", "sfc seq", "init idle", "-- go", "step b", "-- stop -> idle", ""];
    it("TONR: times while TimerEnable is set, DN at PRE, Reset clears; the preset from the tag line", () => {
      const s = sim(["tag t : FBD_TIMER 300ms", "tag run : BOOL", "tag rst : BOOL", "st main", "  t.TimerEnable := run;", "  t.Reset := rst;", "  TONR(t);", "  lamp := t.DN;", ...chart].join("\n"));
      s.setTag("run", true);
      s.scan(); // takes the time
      s.scan();
      s.scan();
      expect([tag(s, "t.ACC"), tag(s, "lamp")]).toEqual([200, false]);
      s.scan();
      expect([tag(s, "t.ACC"), tag(s, "t.DN"), tag(s, "lamp")]).toEqual([300, true, true]);
      s.setTag("rst", true);
      s.scan();
      expect([tag(s, "t.ACC"), tag(s, "t.DN")]).toEqual([0, false]);
      s.setTag("rst", false);
      s.setTag("run", false);
      s.scan();
      expect(tag(s, "t.EN")).toBe(false);
    });

    it("TOFR keeps DN for PRE after TimerEnable falls; RTOR keeps its time", () => {
      const s = sim(["tag f : FBD_TIMER", "tag r : FBD_TIMER", "tag run : BOOL", "st main", "  f.PRE := 200;", "  r.PRE := 300;", "  f.TimerEnable := run;", "  r.TimerEnable := run;", "  TOFR(f);", "  RTOR(r);", ...chart].join("\n"));
      s.setTag("run", true);
      s.scan();
      s.scan();
      expect([tag(s, "f.DN"), tag(s, "r.ACC")]).toEqual([true, 100]);
      s.setTag("run", false);
      s.scan();
      s.scan();
      expect([tag(s, "f.DN"), tag(s, "r.ACC")]).toEqual([true, 100]);
      s.scan();
      expect(tag(s, "f.DN")).toBe(false);
      s.setTag("run", true);
      s.scan();
      s.scan();
      s.scan();
      expect([tag(s, "r.ACC"), tag(s, "r.DN")]).toEqual([300, true]);
    });

    it("CTUD counts rising edges up and down; OSRI / OSFI give one scan on an edge", () => {
      const s = sim(["tag c : FBD_COUNTER = 2", "tag up : BOOL", "tag down : BOOL", "tag o : FBD_ONESHOT", "tag f : FBD_ONESHOT", "st main", "  c.CUEnable := up;", "  c.CDEnable := down;", "  CTUD(c);", "  o.InputBit := up;", "  OSRI(o);", "  f.InputBit := up;", "  OSFI(f);", ...chart].join("\n"));
      const pulse = () => {
        s.setTag("up", true);
        s.scan();
        const rising = tag(s, "o.OutputBit");
        s.scan();
        const held = tag(s, "o.OutputBit");
        s.setTag("up", false);
        s.scan();
        return [rising, held, tag(s, "f.OutputBit")];
      };
      // the first scan sees FALSE (a TRUE input at the controller's first scan is no edge)
      s.scan();
      expect(pulse()).toEqual([true, false, true]);
      pulse();
      expect([tag(s, "c.ACC"), tag(s, "c.DN")]).toEqual([2, true]);
      s.setTag("down", true);
      s.scan();
      s.scan();
      expect([tag(s, "c.ACC"), tag(s, "c.DN")]).toEqual([1, false]);
    });
  });

  it("a division by zero gives Logix's result and a note, once (a minor fault, type 4 code 4)", () => {
    const s = sim(["tag d : DINT = 7", "tag z : DINT", "tag r : REAL", "st main", "  q := d / z;", "  r := 1.5 / 0.0;", "  m := d MOD z;", "", "sfc seq", "init idle", "-- go", "step b", "-- stop -> idle", ""].join("\n"));
    s.scan();
    s.scan();
    expect([tag(s, "q"), tag(s, "r"), tag(s, "m")]).toEqual([7, Infinity, 0]);
    const notes = s.trace.filter((e) => /by zero/.test(e.text)).map((e) => e.text);
    expect(notes).toEqual([
      "a division by zero (z = 0): the controller raises a minor fault (type 4, code 4) and keeps running; the result is the dividend (integers) or infinity (REAL)",
      "a division by zero: the controller raises a minor fault (type 4, code 4) and keeps running; the result is the dividend (integers) or infinity (REAL)",
      "a MOD by zero (z = 0): the controller raises a minor fault (type 4, code 4) and keeps running; the result is 0",
    ]);
  });

  it("a loop that never ends is cut, with a note (the controller's watchdog)", () => {
    const s = sim("st main\n  x := 0;\n  WHILE TRUE DO x := x + 1; END_WHILE;\n  y := 1;\n\nsfc seq\ninit idle\n-- go\nstep b\n-- stop -> idle\n");
    s.scan();
    expect(tag(s, "x")).toBe(100000);
    expect(tag(s, "y")).toBe(true);
    expect(s.trace.filter((e) => e.kind === "note").map((e) => e.text)).toEqual([
      "line 3: the WHILE loop ran 100000 times in one scan: the controller's watchdog would stop it with a major fault; the loop is cut",
    ]);
  });

  it("fires a transition by hand, when its step is active", () => {
    const s = sim(TANK);
    s.scan();
    const g = compile(TANK, { fileName: "t.qsfc" }).graph!;
    const t1 = g.transitions.find((t) => t.condition === "fill.done")!.id;
    expect(s.fire("t", t1)).toBe("fill must be active");
    const t0 = g.transitions.find((t) => t.condition === "start_btn")!.id;
    expect(s.fire("t", t0)).toBeUndefined();
    s.scan();
    expect(active(s)).toEqual(["fill"]);
    expect(s.trace.at(-1)!.text).toBe("by hand: -- start_btn fires: idle → fill");
  });

  it("condition parts: inputs are buttons, comparisons show their value, after and members", () => {
    const s = sim("init a\n-- go AND NOT stop AND count < 10 AND a.done\nstep b 1s\n-- after 300ms -> a\n");
    s.setTag("count", 7);
    s.setTag("go", true);
    const g = compile("init a\n-- go AND NOT stop AND count < 10 AND a.done\nstep b 1s\n-- after 300ms -> a\n", { fileName: "t.qsfc" }).graph!;
    const parts = s.conditionParts("t", g.transitions[0]!.id);
    // NOT stop: one part, true (stop is 0), with stop's own value as its badge
    expect(parts.map((p) => `${p.input ?? ""}${p.label ?? ""}:${p.value}${p.badge ? `/${p.badge}` : ""}`)).toEqual(["go:true", "stop:true/0", "count=7:true", ":false"]);
    s.scan();
    expect(active(s)).toEqual(["b"]);
    scans(s, 3); // b has been active 200 ms
    expect(s.conditionParts("t", g.transitions[1]!.id)[0]!.value).toBe(false);
    s.scan(); // 300 ms: after 300ms is true and fires
    expect(active(s)).toEqual(["a"]);
  });
});
