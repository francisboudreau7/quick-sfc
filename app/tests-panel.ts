/**
 * The Tests list in the bottom section (SPEC §7.8): the file's `test` blocks run in the
 * simulation each time the text settles, a few scans at a time so that typing stays smooth.
 * The run itself is src/sim/tests.ts.
 */
import type { CompileResult } from "../src/compile.js";
import type { TestNode } from "../src/model/ast.js";
import { Simulator } from "../src/sim/index.js";
import { runTest, timeText, type TestResult } from "../src/sim/tests.js";
import { cell, ui } from "./dom.js";

export interface TestsHost {
  goTo(line: number): void;
  /** Runs the test in the simulation on screen, paused where it stops. */
  simulate(test: TestNode): void;
  /** Opens the bottom section and takes the trace out of it. */
  reveal(): void;
  /** The list on screen changed: tests, problems or trace. */
  shown(): void;
}

/** After the last change of the text. */
const DELAY = 400;
/** One slice of work, ms. */
const SLICE = 10;

let host: TestsHost;
let tests: readonly TestNode[] = [];
let results: Array<TestResult | undefined> = [];
let timer: number | undefined;
let open = false;
/** The problems hide the tests: the file has errors. */
let blocked = false;

export const testsShown = (): boolean => open && tests.length > 0;

/** A new compile: the tests run again once the text settles. */
export function testsCompiled(result: CompileResult | undefined, valid: boolean): void {
  window.clearTimeout(timer);
  tests = result?.program.tests ?? [];
  blocked = !valid;
  results = [];
  render();
  host.shown();
  if (!result || !valid || !tests.length) return;
  const run = work(result);
  const slice = (): void => {
    const until = performance.now() + SLICE;
    while (performance.now() < until) {
      if (run.next().done) {
        render();
        return;
      }
    }
    timer = window.setTimeout(slice, 0);
  };
  timer = window.setTimeout(slice, DELAY);
}

function* work(result: CompileResult): Generator<void, void> {
  for (const [i, t] of tests.entries()) {
    try {
      results[i] = yield* runTest(new Simulator(result), t);
    } catch (e) {
      results[i] = { name: t.name, line: t.span.line, ok: false, ms: 0, failure: { line: t.span.line, message: `internal error: ${(e as Error).message}` } };
    }
    render();
    yield;
  }
}

function render(): void {
  const done = results.filter((r) => r);
  const failed = done.filter((r) => !r!.ok).length;
  ui.testsBtn.hidden = tests.length === 0;
  const all = done.length === tests.length;
  ui.testsBtn.textContent = failed ? `✕ Tests: ${failed} failed` : all ? `✓ Tests: ${done.length} passed` : blocked ? "Tests" : "Tests…";
  ui.testsBtn.className = `panel-action tests-btn${failed ? " err" : all ? " ok" : ""}`;
  if (!testsShown()) return;
  ui.testList.replaceChildren(
    ...tests.map((t, i) => {
      const r = results[i];
      const li = document.createElement("li");
      const b = cell("button", "", `problem test-row ${r ? (r.ok ? "passed" : "error") : "waiting"}`) as HTMLButtonElement;
      b.type = "button";
      const sev = cell("span", r ? (r.ok ? "✓" : "✕") : "·", "sev");
      sev.setAttribute("aria-hidden", "true");
      const line = r?.failure?.line ?? t.span.line;
      const body = cell("span", "", "text");
      body.append(cell("span", t.name || "(no name)", "msg"));
      const note = r?.failure ? r.failure.message : r ? "" : blocked ? "not run: fix the errors first" : "running…";
      if (note) body.append(cell("span", note.replaceAll("`", ""), "hint"));
      b.append(sev, cell("span", r ? (r.ok ? "Passed" : "Failed") : "Not run", "sr-only"), cell("span", r && t.broken === undefined ? timeText(r.ms) : "", "code"), body, cell("span", `line ${line}`, "loc"));
      b.addEventListener("click", () => host.goTo(line));
      li.append(b);
      if (r && t.broken === undefined) {
        const sim = cell("button", "▶ Simulate", "problem-copy") as HTMLButtonElement;
        sim.type = "button";
        sim.title = r.ok ? "Run this test in the simulation, paused at its end" : `Run this test in the simulation, paused at line ${line}`;
        sim.setAttribute("aria-label", `Simulate the test ${t.name}`);
        sim.addEventListener("click", () => host.simulate(t));
        li.append(sim);
      }
      return li;
    }),
  );
}

export function installTestsPanel(h: TestsHost): void {
  host = h;
  // from the trace or a closed section, it shows the tests; from the tests, the problems
  ui.testsBtn.addEventListener("click", () => {
    const on = ui.testList.hidden;
    if (on) h.reveal();
    open = on;
    render();
    h.shown();
  });
}
