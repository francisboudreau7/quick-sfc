/**
 * Runs a file's `test` blocks in the simulation (SPEC §7.8). Each test starts the program from
 * its first scan. `set` and `pulse` lines act together at the next scan; `expect` checks once the
 * program has run a scan with them, and a step that has just become active has run once, so that
 * `expect fill within 1s` then `expect valve` sees the step's outputs. A generator, so that the app stays responsive. Pure.
 */
import type { CompileResult } from "../compile.js";
import type { SourceText, TestNode } from "../model/ast.js";
import { parseExpr, type Expr } from "../st/expr.js";
import { Simulator } from "./index.js";

export interface TestResult {
  name: string;
  /** The `test` line. */
  line: number;
  ok: boolean;
  /** Simulated time, ms. */
  ms: number;
  /** The line that failed, or that can't be run. */
  failure?: { line: number; message: string };
}

/** Scans between two pauses of the generator. */
const CHUNK = 50;
/** After a failure, how long the condition is still watched, to say that it came late. */
const LATE = 1000;

/** `5s`, `1.5s`, `2m`, `300ms`. */
export function timeText(ms: number): string {
  if (ms >= 3600000 && ms % 3600000 === 0) return `${ms / 3600000}h`;
  if (ms >= 60000 && ms % 60000 === 0) return `${ms / 60000}m`;
  return ms < 1000 ? `${ms}ms` : `${ms / 1000}s`;
}

/** Runs one test on `sim` (a new or reset simulator); the simulator is left where the test stopped. */
export function* runTest(sim: Simulator, test: TestNode, late = true): Generator<void, TestResult> {
  const done = (failure?: TestResult["failure"]): TestResult => ({ name: test.name, line: test.span.line, ok: !failure, ms, ...(failure ? { failure } : {}) });
  let ms = 0;
  if (test.broken !== undefined) return done({ line: test.broken, message: "not run: this line has a problem (Problems panel)" });
  let n = 0;
  /** Set since the last scan. */
  let pending = new Set<string>();
  /** Pulsed in the last scan: they are back to 0, which the program hasn't seen yet. */
  let pulsed = new Set<string>();
  let nextPulsed = new Set<string>();
  let ran = false;
  function* scan(): Generator<void, void> {
    sim.scan();
    ms = sim.time;
    ran = true;
    pending = new Set();
    pulsed = nextPulsed;
    nextPulsed = new Set();
    if (++n % CHUNK === 0) yield;
  }
  const parsed = new Map<SourceText, Expr>();
  const expr = (s: SourceText): Expr => {
    let e = parsed.get(s);
    if (!e) parsed.set(s, (e = parseExpr(s.text)));
    return e;
  };
  for (const c of test.commands) {
    const fail = (message: string): TestResult => done({ line: c.span.line, message });
    if (c.k === "set" || c.k === "pulse") {
      const name = c.target.text;
      const why = sim.cantSet(name, c.k === "pulse");
      if (why) return fail(why);
      const k = name.toLowerCase();
      // the same tag again: the program has to see its last value (a pulse: 1, then 0)
      while (pending.has(k) || pulsed.has(k)) yield* scan();
      pending.add(k);
      if (c.k === "pulse") {
        sim.pulse(name);
        nextPulsed.add(k);
        continue;
      }
      if (!c.value) {
        sim.setTag(name, true);
        continue;
      }
      const v = sim.check(expr(c.value));
      if (v.problem) return fail(v.problem);
      const was = sim.valueOf(name)!.value;
      if ((typeof was === "string") !== (typeof v.value === "string")) return fail(`\`${name}\` can't be set to \`${c.value.text}\`: ${typeof was === "string" ? "it holds a text, written 'abc'" : "it isn't a STRING"}`);
      sim.setTag(name, v.value);
      continue;
    }
    const start = sim.time;
    if (c.k === "wait") {
      while (sim.time - start < c.ms) yield* scan();
      continue;
    }
    if (!ran || pending.size || sim.justActivated()) yield* scan();
    const e = expr(c.cond);
    let now = sim.check(e);
    if (now.problem) return fail(now.problem);
    if (typeof now.value !== "boolean") return fail(`\`${c.cond.text}\` is a value, not true or false: compare it, e.g. \`${c.cond.text} = ${typeof now.value === "string" ? `'${now.value}'` : now.value}\``);
    while (now.value !== true && sim.time - start < (c.within ?? 0)) {
      yield* scan();
      now = sim.check(e);
      if (now.problem) return fail(now.problem);
    }
    if (now.value === true) continue;
    const limit = c.within === undefined ? "" : ` within ${timeText(c.within)}`;
    const at = sim.time;
    const result = fail(`\`${c.cond.text}\` was not true${limit}: ${now.values.join(", ")}`);
    if (!late) return result;
    const active = sim.stepList().filter((s) => s.active).map((s) => s.name);
    if (active.length) result.failure!.message += `; active: ${active.join(", ")}`;
    while (sim.time - at < LATE) {
      yield* scan();
      if (sim.check(e).value !== true) continue;
      result.failure!.message += `. It became true ${timeText(sim.time - at)} later`;
      break;
    }
    return result;
  }
  return done();
}

/** Every test of an error-free program, in file order. */
export function* runTests(result: CompileResult): Generator<void, TestResult[]> {
  const out: TestResult[] = [];
  for (const t of result.program.tests ?? []) out.push(yield* runTest(new Simulator(result), t));
  return out;
}

/** The same, at once (the command line). */
export function runAllTests(result: CompileResult): TestResult[] {
  const g = runTests(result);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
