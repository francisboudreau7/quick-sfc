/**
 * Simulation in the window (Phase 4e, docs/mockups/sim): the chart runs like the PLC, scan by
 * scan. The bar (play, step, reset, speed, scan time), the live tags and the trace, and clicks on
 * the diagram (an input toggles, a transition fires). The pure part is app/sim.ts.
 */
import type { CompiledRoutine, CompileResult } from "../src/compile.js";
import type { Graph } from "../src/model/graph.js";
import { Simulator, type SimTag } from "../src/sim/index.js";
import { TAG_TYPES } from "../src/model/types.js";
import type { TestNode } from "../src/model/ast.js";
import { runTest } from "../src/sim/tests.js";
import { cell, el, toast, ui } from "./dom.js";
import { testsShown } from "./tests-panel.js";
import type { Editor } from "./editor.js";
import { ICON_PUSH, ICON_TOGGLE, activeLines, clockText, routineLive, traceLines } from "./sim.js";
import { simView } from "./simview.js";

/** What the simulation needs from the window. */
export interface SimHost {
  editor: Editor;
  /** The chart open now: compiled (undefined while it has none) and its error count; undefined when no chart is open. */
  chart(): { result: CompileResult | undefined; errors: number } | undefined;
  /** The editor stays read-only after the simulation (a watched file). */
  readOnlyAfter(): boolean;
  /** View → Rung power lines. */
  rungPower(): boolean;
  /** The SFC diagram in the pane now (its graph), for firing a transition. */
  drawnGraph(): Graph | undefined;
  /** Redraws the diagram (it shows the simulation's state). */
  redraw(): void;
  /** The simulation stopped: the diagram is drawn again from scratch, before the panels. */
  forgetDrawing(): void;
  /** After the panels: the diagram and the routine tabs as without a simulation. */
  afterStop(): void;
  /** The tag table (shown again when the simulation stops). */
  renderTags(): void;
  /** The routine on screen (its tab), for Live tags' "This routine only". */
  activeRoutine(): CompiledRoutine | undefined;
}

let host: SimHost;
let sim: Simulator | undefined;
let simTimer: number | undefined;
let simRev = 0;
let showTrace = false;
/** The input held down by its push button in the live tags, and its value before. */
let pushed: string | undefined;
let pushedBefore = false;
/** Live tags: only the tags of the routine on screen (remembered in this browser). */
let thisRoutineOnly = readPref();

function readPref(): boolean {
  try {
    return localStorage.getItem("qsfc.sim.thisRoutineOnly") === "1";
  } catch {
    return false;
  }
}

/** Live tags' "This routine only" checkbox, made once. */
let filterEls: { label: HTMLElement; box: HTMLInputElement; name: HTMLElement } | undefined;
function routineFilter(): { label: HTMLElement; box: HTMLInputElement; name: HTMLElement } {
  if (filterEls) return filterEls;
  const label = cell("label", "", "live-filter");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.dataset["filter"] = "routine";
  const name = cell("span", "", "live-note");
  label.append(box, " This routine only", name);
  return (filterEls = { label, box, name });
}

/** The routine on screen changed: with "This routine only", the list follows it. */
export function simRoutineShown(): void {
  if (sim && thisRoutineOnly) renderSimPanels();
}

/** The tags `r` reads or writes (lower case): those used on its lines. */
function tagsOf(r: CompiledRoutine): Set<string> {
  const out = new Set<string>();
  for (const t of host.chart()?.result?.tags ?? []) {
    if (t.uses.some((u) => u.line >= r.lines.from && u.line <= r.lines.to)) out.add(t.name.toLowerCase());
  }
  return out;
}

/** A held push button released: the input gets its value from before the press back. */
function releasePush(): void {
  if (pushed === undefined) return;
  const name = pushed;
  pushed = undefined;
  if (!sim) return;
  sim.setTag(name, pushedBefore);
  renderSim();
}


/** The running simulation, if any. */
export const currentSim = (): Simulator | undefined => sim;
/** Changes with every redraw of the simulation (part of the diagram's cache key). */
export const simRevision = (): number => simRev;

export function startSim(): void {
  if (sim) return;
  const chart = host.chart();
  const result = chart?.result;
  if (!chart || !result || chart.errors > 0 || !result.routines.length) {
    toast(chart ? "Fix the errors in the Problems panel before simulating" : "Open a chart to simulate it", "error");
    return;
  }
  sim = new Simulator(result);
  sim.scanMs = Number(ui.simScan.value) || 100;
  sim.scan();
  host.editor.setReadOnly(true);
  ui.simBar.hidden = false;
  ui.simBtn.textContent = "■ Stop";
  ui.simBtn.classList.add("on");
  document.body.classList.add("sim-on");
  showTrace = true;
  renderSim();
  // Simulate starts running right away (Pause / Step are in the bar)
  playSim();
}

export function stopSim(): void {
  if (!sim) return;
  pauseSim();
  sim = undefined;
  host.editor.setReadOnly(host.readOnlyAfter());
  host.editor.setSimLines([], []);
  host.editor.setSimView(null);
  ui.simBar.hidden = true;
  ui.simBtn.textContent = "▶ Simulate";
  ui.simBtn.classList.remove("on");
  document.body.classList.remove("sim-on");
  showTrace = false;
  host.forgetDrawing();
  renderSimPanels();
  host.afterStop();
}

function playSim(): void {
  if (!sim || simTimer !== undefined) return;
  simTimer = window.setInterval(() => {
    if (!sim) return;
    for (let k = 0; k < (Number(ui.simSpeed.value) || 1); k++) sim.scan();
    renderSim();
  }, sim.scanMs);
  ui.simPlay.textContent = "❚❚ Pause";
  ui.simPlay.classList.add("on");
}

function pauseSim(): void {
  if (simTimer !== undefined) window.clearInterval(simTimer);
  simTimer = undefined;
  ui.simPlay.textContent = "▶ Play";
  ui.simPlay.classList.remove("on");
}

/** Runs a test (SPEC §7.8) in the simulation on screen, paused where it stops: its failure, or its end. */
export function simulateTest(test: TestNode): void {
  startSim();
  if (!sim) return;
  pauseSim();
  sim.reset();
  // the scan time the tests run with
  sim.scanMs = 100;
  ui.simScan.value = "100";
  const run = runTest(sim, test, false);
  let r = run.next();
  while (!r.done) r = run.next();
  renderSim();
  toast(r.value.failure ? `Paused at line ${r.value.failure.line}: ${r.value.failure.message.replaceAll("`", "")}` : `${test.name}: passed, paused at its end`, r.value.ok ? undefined : "error", 6000);
}

/** The trace gives its place to the tests' list. */
export function hideTrace(): void {
  if (!sim || !showTrace) return;
  showTrace = false;
  renderSimPanels();
}

/** Redraws everything the simulation touches. */
export function renderSim(): void {
  const result = host.chart()?.result;
  if (!sim || !result) return;
  simRev++;
  host.redraw();
  renderSimPanels();
  const lines = activeLines(sim, result.routines);
  host.editor.setSimLines(lines.steps, lines.actions);
  host.editor.setSimView(simView(host.editor.lines(), result, sim, { power: host.rungPower() }));
  ui.simClock.textContent = clockText(sim.time, sim.scans);
  for (const b of ui.routineTabs.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const r = result.routines[Number(b.dataset["index"])];
    b.classList.toggle("sim-live", !!r && routineLive(sim, r.name));
  }
}

/**
 * Input switches in the live tags: one handler on the list, on mouse-down. While playing, the
 * list is rebuilt every scan; a click (down and up on the same button) could then be lost.
 */
function liveSwitch(e: MouseEvent | KeyboardEvent): void {
  const p = (e.target as Element | null)?.closest?.<HTMLElement>(".live-push[data-tag]");
  if (p && sim) {
    // a push button: the opposite of the input's value while held (an input that is on goes to 0,
    // as a normally closed button); its release (anywhere) gives the value back
    e.preventDefault();
    const name = p.dataset["tag"]!;
    if (pushed !== undefined) return;
    pushedBefore = sim.valueOf(name)?.value === true;
    pushed = name;
    sim.setTag(name, !pushedBefore);
    renderSim();
    ui.liveTags.querySelector<HTMLElement>(`.live-push[data-tag="${CSS.escape(name)}"]`)?.focus();
    return;
  }
  const b = (e.target as Element | null)?.closest?.<HTMLElement>(".live-sw[data-tag]");
  if (!b || !sim) return;
  e.preventDefault();
  const name = b.dataset["tag"]!;
  if (e.shiftKey) sim.pulse(name);
  else sim.toggle(name);
  renderSim();
  // keep the keyboard focus on the same switch after the list is rebuilt
  ui.liveTags.querySelector<HTMLElement>(`.live-sw[data-tag="${CSS.escape(name)}"]`)?.focus();
}

/**
 * The trace or the problems in the bottom section, as the Trace button says; neither while the
 * section is collapsed (its arrow).
 */
export function syncTraceShown(): void {
  const open = !ui.problems.classList.contains("collapsed");
  const trace = !!sim && showTrace;
  ui.traceList.hidden = !open || !trace;
  ui.testList.hidden = !open || trace || !testsShown();
  ui.testsBtn.setAttribute("aria-pressed", String(!ui.testList.hidden));
  ui.problemList.hidden = !open || trace || testsShown();
}

/** Live tags (in place of the tag table) and the trace (in place of the problems). */
export function renderSimPanels(): void {
  ui.liveTags.hidden = !sim;
  ui.traceBtn.hidden = !sim;
  ui.traceBtn.setAttribute("aria-pressed", String(showTrace));
  syncTraceShown();
  el("tags-title").firstChild!.textContent = sim ? "Live tags " : "Tags ";
  if (!sim) {
    ui.liveTags.replaceChildren();
    ui.traceList.replaceChildren();
    host.renderTags();
    return;
  }
  ui.tagTable.hidden = true;
  ui.xref.hidden = true;
  ui.tagsTabs.hidden = true;
  ui.tagsEmpty.hidden = true;
  const s = sim;
  // While a value is being typed in the list, it isn't rebuilt (it is, every scan, while
  // playing): a new field would lose what is typed and its change. It catches up on leaving it.
  const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== "checkbox" && ui.liveTags.contains(document.activeElement);
  const tags = s.tagList();
  const rows: HTMLElement[] = [];
  const head = (title: string, note: string): void => {
    const h = cell("div", "", "live-h");
    h.append(cell("span", title), cell("span", note, "live-note"));
    rows.push(h);
  };
  // grouped by type (in the language's order: BOOL, the integers, REAL, STRING, TIMER…), then
  // by name; a structure's members go with their own types
  const rank = (t: SimTag): number => {
    const i = TAG_TYPES.indexOf(t.type);
    return i < 0 ? TAG_TYPES.length : i;
  };
  const byType = (a: SimTag, b: SimTag): number => rank(a) - rank(b) || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
  // "This routine only": the tags the routine on screen uses (a member goes with its tag)
  const routine = thisRoutineOnly ? host.activeRoutine() : undefined;
  const used = routine ? tagsOf(routine) : undefined;
  const shown = used ? tags.filter((t) => used.has(/^[A-Za-z_]\w*/.exec(t.name)![0].toLowerCase())) : tags;
  // made once and never taken out of the list (it is rebuilt every scan while playing): a click
  // whose element leaves the page between press and release is dropped by the browser
  const f = routineFilter();
  f.box.checked = thisRoutineOnly;
  f.name.textContent = routine ? ` · ${routine.name}` : "";
  const ins = shown.filter((t) => t.input).sort(byType);
  const outs = shown.filter((t) => !t.input).sort(byType);
  /** A type's name before its group; over the BOOL inputs, what each column of buttons does. */
  const group = (t: SimTag, prev: SimTag | undefined, input: boolean): void => {
    if (prev && prev.type === t.type) return;
    const g = cell("div", "", "live-row live-group");
    const ctl = cell("span", "", input && t.type === "BOOL" ? "live-ctl" : "");
    if (input && t.type === "BOOL") ctl.append(cell("span", ""), cell("span", "Toggle", "live-colname"), cell("span", "Hold", "live-colname"));
    g.append(ctl, cell("span", t.type, "live-type"));
    rows.push(g);
  };
  if (ins.length) head("Inputs", "");
  for (const [k, t] of ins.entries()) {
    group(t, ins[k - 1], true);
    const row = cell("div", "", "live-row");
    if (t.type === "BOOL") {
      // the value, a switch (click: on / off, Shift+click: one scan) and a push button (the
      // opposite while held); while held, the switch keeps showing the value the input goes back to
      const latched = pushed === t.name ? pushedBefore : t.value === true;
      const ctl = cell("span", "", "live-ctl");
      const bit = cell("span", t.value ? "1" : "0", `live-bit${t.value ? " on" : ""}`);
      const sw = cell("button", "", `live-sw${latched ? " on" : ""}`) as HTMLButtonElement;
      sw.type = "button";
      sw.title = `${t.name} = ${t.value ? 1 : 0}: click to toggle, Shift+click for one scan`;
      sw.setAttribute("aria-label", `Toggle ${t.name}`);
      sw.dataset["tag"] = t.name;
      sw.innerHTML = ICON_TOGGLE;
      const push = cell("button", "", `live-push${pushed === t.name ? " on" : ""}`) as HTMLButtonElement;
      push.type = "button";
      push.title = `${t.name}: ${latched ? 0 : 1} while you hold the mouse button (or the space bar)`;
      push.setAttribute("aria-label", `Hold ${t.name}`);
      push.dataset["tag"] = t.name;
      push.innerHTML = ICON_PUSH;
      ctl.append(bit, sw, push);
      row.append(ctl);
    } else {
      const inp = document.createElement("input");
      // a STRING input takes text (Phase 6a-2), a number input a number
      const text = t.type === "STRING";
      inp.type = text ? "text" : "number";
      inp.className = text ? "live-num live-text" : "live-num";
      if (text) inp.maxLength = 82;
      inp.value = String(t.value);
      inp.setAttribute("aria-label", t.name);
      inp.addEventListener("change", () => {
        s.setTag(t.name, text ? inp.value : Number(inp.value) || 0);
        renderSim();
      });
      row.append(inp);
    }
    row.append(cell("span", t.name, "live-name"), cell("span", t.description ?? "", "live-note"));
    rows.push(row);
  }
  if (outs.length) head("Outputs", "");
  for (const [k, t] of outs.entries()) {
    group(t, outs[k - 1], false);
    const row = cell("div", "", "live-row");
    if (t.type === "BOOL") row.append(cell("span", "", `live-lamp${t.value ? " on" : ""}`));
    else if (typeof t.value === "string") row.append(cell("span", "", "live-val"));
    else {
      // a long number is cut with an ellipsis; its full value on hover
      const v = typeof t.value === "number" ? String(Math.round(t.value * 100) / 100) : String(t.value);
      const val = cell("span", v, "live-val");
      val.title = `${t.name} = ${v}`;
      row.append(val);
    }
    const note = cell("span", "", "live-note");
    // a STRING's text goes after its name, where it has room (the value column is narrow)
    if (typeof t.value === "string") note.append(cell("span", `'${t.value}'`, "live-str"));
    note.append(t.description ?? "");
    row.append(cell("span", t.name, "live-name"), note);
    rows.push(row);
  }
  const steps = s.stepList().filter((x) => !routine || x.routine.toLowerCase() === routine.name.toLowerCase());
  if (steps.length) head("Steps", "");
  const multi = new Set(steps.map((x) => x.routine)).size > 1;
  for (const st of steps) {
    const row = cell("div", "", `live-row${st.active ? " live-active" : ""}`);
    const time = st.active ? `${(st.t / 1000).toFixed(1)} s${st.presetMs ? ` of ${st.presetMs / 1000} s` : ""}` : st.count ? `ran ${st.count}×` : "";
    row.append(cell("span", "", `live-lamp${st.active ? " on" : ""}`), cell("span", multi ? `${st.routine} · ${st.name}` : st.name, "live-name"), cell("span", time, "live-note"));
    rows.push(row);
  }
  if (!typing) {
    if (ui.liveTags.firstChild !== f.label) ui.liveTags.replaceChildren(f.label);
    while (f.label.nextSibling) f.label.nextSibling.remove();
    ui.liveTags.append(...rows);
  }
  ui.tagCount.textContent = String(shown.length);
  if (showTrace) {
    ui.traceList.replaceChildren(...traceLines(s.trace).map((l) => cell("li", l.text, `trace-${l.kind}`)));
  }
}

/** A click on the diagram while simulating: an input toggles, a transition fires. True when handled. */
export function simClick(target: EventTarget | null, shift: boolean): boolean {
  const result = host.chart()?.result;
  if (!sim || !result) return false;
  const t = target as Element | null;
  const input = t?.closest?.("[data-input]")?.getAttribute("data-input");
  if (input) {
    if (shift) sim.pulse(input);
    else sim.toggle(input);
    renderSim();
    return true;
  }
  const g = t?.closest?.(".qsfc-transition");
  const id = g?.getAttribute("data-id");
  const graph = host.drawnGraph();
  const routine = graph ? result.routines.find((r) => r.graph === graph) : undefined;
  if (id && routine) {
    const why = sim.fire(routine.name, id);
    if (why) toast(`This transition can't fire now: ${why}`, "error");
    else {
      sim.scan();
      renderSim();
    }
    return true;
  }
  return false;
}

/** The bar's and the live tags' handlers (once, at startup). */
export function installSimPanel(h: SimHost): void {
  host = h;
  ui.liveTags.addEventListener("pointerdown", (e) => {
    if (e.button === 0) liveSwitch(e);
  });
  ui.liveTags.addEventListener("change", (e) => {
    const box = e.target as HTMLInputElement;
    if (box.dataset["filter"] !== "routine") return;
    thisRoutineOnly = box.checked;
    try {
      localStorage.setItem("qsfc.sim.thisRoutineOnly", thisRoutineOnly ? "1" : "0");
    } catch {
      // private mode: the choice lasts until the page is closed
    }
    renderSimPanels();
  });
  ui.liveTags.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) liveSwitch(e);
  });
  // a held push button is released wherever the mouse or the key comes up (the list is rebuilt
  // every scan while playing, so the button under the pointer may be a new one)
  window.addEventListener("pointerup", releasePush);
  window.addEventListener("pointercancel", releasePush);
  window.addEventListener("blur", releasePush);
  ui.liveTags.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") releasePush();
  });
  ui.simPlay.addEventListener("click", () => (simTimer === undefined ? playSim() : pauseSim()));
  el("sim-step").addEventListener("click", () => {
    if (!sim) return;
    pauseSim();
    sim.scan();
    renderSim();
  });
  el("sim-reset").addEventListener("click", () => {
    if (!sim) return;
    pauseSim();
    sim.reset();
    sim.scan();
    renderSim();
  });
  el("sim-stop").addEventListener("click", () => stopSim());
  ui.simScan.addEventListener("change", () => {
    if (!sim) return;
    sim.scanMs = Number(ui.simScan.value) || 100;
    if (simTimer !== undefined) {
      pauseSim();
      playSim();
    }
  });
  ui.simSpeed.addEventListener("change", () => {
    if (simTimer !== undefined) {
      pauseSim();
      playSim();
    }
  });
  ui.traceBtn.addEventListener("click", () => {
    showTrace = !showTrace;
    renderSimPanels();
  });
}
