/**
 * The Help view (mockup docs/mockups/help): Learning qSFC, Reference and the cheat sheet, over
 * the editor. Pages are example-first; each example is a playground (the app's editor and
 * diagram; edits are never saved). Content: app/help/content.ts, app/help/problems.ts.
 */
import type { CompileResult } from "../../src/compile.js";
import { programStepNames } from "../../src/model/ast.js";
import { hasErrors, type Diagnostic } from "../../src/model/diagnostics.js";
import type { SimDraw } from "../../src/render/svg.js";
import { Simulator } from "../../src/sim/index.js";
import type { CompletionInfo } from "../complete.js";
import type { Editor, EditorCallbacks } from "../editor.js";
import { ICON_TOGGLE, activeLines, clockText, simDraw } from "../sim.js";
import { LESSONS, REFERENCE, REFERENCE_GROUPS, findEntry, findLesson, searchReference } from "./content.js";
import { codeHtml, compileExample, diagramsHtml, escapeHtml, inline, learningPage, referencePage } from "./page.js";
import { PROBLEM_GROUPS, findProblem } from "./problems.js";
import { PROBLEM_FIXES } from "./problem-fixes.js";

export type HelpTab = "learning" | "reference" | "cheatsheet";

export interface HelpDeps {
  makeEditor(parent: HTMLElement, cb: EditorCallbacks): Editor;
  completionFor(r: CompileResult | undefined): CompletionInfo;
  /** Routine `i` of `r` as the app draws it (look, numbers, actions from View), live when simulating. */
  svg(r: CompileResult, i: number, sim?: SimDraw, ladder?: LadderLive): string;
  openInEditor(source: string, label: string): void;
  /** The cheat sheet page (docs/cheatsheet.html). */
  cheatsheetHtml: string;
  /** Opens an HTML page in a new tab (or downloads it). */
  openPage(html: string, fileName: string): void;
  /** Called after the view closes (focus back to the editor). */
  onClose(): void;
}

/** A ladder routine's live state in a playground's simulation. */
export interface LadderLive {
  rungs: ReturnType<Simulator["ladderState"]>;
  isInput: (tag: string) => boolean;
  /** Phase 5f: the routine ran in the last scan (wires lit), tag values for the boxes. */
  ran?: boolean;
  value?: (path: string) => number | boolean | string | undefined;
}

export interface Help {
  open(tab: HelpTab, id?: string): void;
  /** Reference → Problems at `code`: what it means, its fix, an example that gives it. */
  openProblem(code: string): void;
  close(): void;
  readonly isOpen: boolean;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};

const button = (label: string, cls = "btn"): HTMLButtonElement => {
  const b = h("button", cls);
  b.type = "button";
  b.textContent = label;
  return b;
};

/** A live example: editable code, the diagram and the problems follow as you type. Run simulates it. */
class Playground {
  readonly root = h("div", "help-pg");
  private editor: Editor;
  private result: CompileResult | undefined;
  private timer: number | undefined;
  private readonly dia = h("div", "help-pg-dia");
  private readonly problems = h("ul", "help-pg-problems");
  private readonly codeHost = h("div", "help-pg-code");
  private readonly runBtn = button("▶ Run");
  private readonly strip = h("div", "help-pg-sim");
  private sim: Simulator | undefined;
  private simTimer: number | undefined;
  /** The strip's parts while running, built once per run and updated each scan (so a press is never lost). */
  private live: { clock: HTMLElement; tags: Map<string, HTMLElement> } | undefined;

  constructor(
    private source: string,
    private readonly deps: HelpDeps,
    label: string,
  ) {
    const bar = h("div", "help-pg-bar");
    bar.append(h("span", "help-pg-title", "Playground"), h("span", "help-pg-note", "edit me: the diagram follows"), h("span", "sp"));
    const reset = button("Reset");
    reset.addEventListener("click", () => this.load(this.source));
    const open = button("Open in the editor", "btn primary");
    open.title = "Copy this example to a new, unsaved file";
    open.addEventListener("click", () => deps.openInEditor(this.editor.getText(), label));
    this.runBtn.title = "Simulate this example: toggle the inputs, watch the steps";
    this.runBtn.addEventListener("click", () => (this.sim ? this.stop() : this.run()));
    bar.append(reset, this.runBtn, open);
    const body = h("div", "help-pg-body");
    body.append(this.codeHost, this.dia);
    this.strip.hidden = true;
    this.root.append(bar, body, this.strip, this.problems);
    // pointerdown, not click: the diagram is redrawn each scan, and a click needs the same element
    // under the mouse when it goes down and up
    this.dia.addEventListener("pointerdown", (e) => {
      if (e.button === 0) this.diagramClick(e);
    });
    this.strip.addEventListener("pointerdown", (e) => {
      const b = (e.target as Element | null)?.closest<HTMLElement>("[data-tag]");
      if (e.button !== 0 || !b || !this.sim) return;
      e.preventDefault();
      this.press(b.dataset["tag"]!, e.shiftKey);
    });
    this.strip.addEventListener("keydown", (e) => {
      const b = (e.target as Element | null)?.closest<HTMLElement>("[data-tag]");
      if (!b || !this.sim || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.press(b.dataset["tag"]!, e.shiftKey);
    });
    this.editor = deps.makeEditor(this.codeHost, {
      onChange: () => this.schedule(),
      onCursor: () => undefined,
      completionInfo: () => deps.completionFor(this.result),
    });
    this.load(source);
  }

  /** Replaces the code (Reset, or a problem's example). */
  load(source: string, keep = false): void {
    this.stop();
    if (!keep) this.source = source;
    this.editor.setText(source, true);
    this.sizeEditor();
    this.compileNow();
  }

  private sizeEditor(): void {
    const lines = this.editor.lines().length;
    this.codeHost.style.height = `${Math.max(140, Math.min(560, lines * 20 + 34))}px`;
  }

  private schedule(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.sizeEditor();
      this.compileNow();
    }, 150);
  }

  private compileNow(): void {
    let r: CompileResult;
    try {
      r = compileExample(this.editor.getText());
    } catch {
      return;
    }
    this.result = r;
    this.editor.setDiagnostics(r.diagnostics);
    this.editor.setStepNames(programStepNames(r.program));
    this.drawDiagram();
    this.renderProblems(r.diagnostics);
  }

  private drawDiagram(): void {
    const r = this.result;
    if (!r) return;
    const sim = this.sim;
    const html = diagramsHtml(r, (res, i) => {
      const routine = res.routines[i]!;
      const live = sim ? simDraw(sim, routine) : undefined;
      const ladder = sim && routine.node.kind === "ladder"
        ? { rungs: sim.ladderState(routine.name), isInput: (t: string) => sim.isInput(t), ran: sim.ranLastScan(routine.name), value: (p: string) => sim.valueOf(p)?.value }
        : undefined;
      return `<div data-routine="${escapeHtml(routine.name)}">${this.deps.svg(res, i, live, ladder)}</div>`;
    });
    if (html) {
      this.dia.innerHTML = html;
      this.dia.classList.remove("stale");
    } else this.dia.classList.add("stale");
  }

  /** Run: the same simulation as the app's (SPEC §9.3), inputs as toggles under the code. */
  private run(): void {
    const r = this.result;
    if (!r || hasErrors(r.diagnostics) || !r.routines.some((x) => x.graph || x.node.kind === "ladder")) {
      this.strip.hidden = false;
      this.strip.replaceChildren(h("span", "help-pg-sim-note", "Fix the problems first: then Run simulates the chart."));
      return;
    }
    this.sim = new Simulator(r);
    this.sim.scan();
    this.editor.setReadOnly(true);
    this.runBtn.textContent = "■ Stop";
    this.runBtn.classList.add("on");
    this.root.classList.add("sim-on");
    this.simTimer = window.setInterval(() => {
      this.sim?.scan();
      this.renderSim();
    }, this.sim.scanMs);
    this.renderSim();
  }

  /** An input button pressed: toggle (Shift: true for one scan). */
  private press(tag: string, oneScan: boolean): void {
    const s = this.sim;
    if (!s) return;
    if (oneScan) s.pulse(tag);
    else s.toggle(tag);
    this.renderSim();
  }

  private stop(): void {
    window.clearInterval(this.simTimer);
    this.simTimer = undefined;
    this.live = undefined;
    this.strip.hidden = true;
    this.strip.replaceChildren();
    if (!this.sim) return;
    this.sim = undefined;
    this.editor.setReadOnly(false);
    this.editor.setSimLines([], []);
    this.runBtn.textContent = "▶ Run";
    this.runBtn.classList.remove("on");
    this.root.classList.remove("sim-on");
    this.drawDiagram();
  }

  private renderSim(): void {
    const s = this.sim;
    const r = this.result;
    if (!s || !r) return;
    this.drawDiagram();
    const lines = activeLines(s, r.routines);
    this.editor.setSimLines(lines.steps, lines.actions);
    this.strip.hidden = false;
    const tags = s.tagList();
    if (!this.live) this.live = this.buildStrip(s, tags);
    this.live.clock.textContent = `▶ ${clockText(s.time, s.scans)}`;
    for (const t of tags) {
      const el = this.live.tags.get(t.name);
      if (!el) continue;
      const v = typeof t.value === "boolean" ? (t.value ? "1" : "0") : typeof t.value === "string" ? `'${t.value}'` : fmtValue(t.value);
      if (el instanceof HTMLInputElement) {
        if (document.activeElement !== el) el.value = v; // a number being typed keeps its text
        continue;
      }
      el.classList.toggle("on", t.value === true);
      el.querySelector(".live-lamp")?.classList.toggle("on", t.value === true);
      for (const x of el.querySelectorAll(".live-sw, .live-bit")) x.classList.toggle("on", t.value === true);
      const val = el.querySelector(".v");
      if (val) val.textContent = v;
    }
  }

  /**
   * The strip for one run: inputs (buttons, number fields) and outputs (each with its value:
   * BOOL lit when on, numbers, timers and counters with their ACC). Updated in place each scan.
   */
  private buildStrip(s: Simulator, tags: ReturnType<Simulator["tagList"]>): NonNullable<Playground["live"]> {
    const clock = h("span", "help-pg-sim-clock");
    const map = new Map<string, HTMLElement>();
    const parts: HTMLElement[] = [clock];
    const ins = tags.filter((t) => t.input);
    const outs = tags.filter((t) => !t.input);
    if (ins.length) parts.push(h("span", "help-pg-sim-label", "Inputs:"));
    for (const t of ins) {
      if (t.type === "BOOL") {
        // as a row of the simulation panel's live tags: name, value, the toggle button
        const wrap = h("span", "help-pg-in");
        const b = button("", "live-sw");
        b.dataset["tag"] = t.name;
        b.title = `Toggle ${t.name} (Shift+click: on for one scan)`;
        b.setAttribute("aria-label", `Toggle ${t.name}`);
        b.innerHTML = ICON_TOGGLE;
        wrap.append(document.createTextNode(t.name), h("span", "v live-bit"), b);
        map.set(t.name, wrap);
        parts.push(wrap);
      } else {
        const wrap = h("label", "help-pg-num", escapeHtml(t.name));
        const inp = document.createElement("input");
        inp.type = "number";
        inp.className = "live-num";
        inp.addEventListener("change", () => {
          s.setTag(t.name, Number(inp.value) || 0);
          inp.blur();
          this.renderSim();
        });
        wrap.append(inp);
        map.set(t.name, inp);
        parts.push(wrap);
      }
    }
    if (outs.length) parts.push(h("span", "help-pg-sim-label", "Outputs:"));
    for (const t of outs) {
      // a BOOL output is a lamp, as on an output card; numbers, timers and counters show their value
      const o = h("span", "help-pg-out");
      o.title = t.type === "TIMER" || t.type === "COUNTER" ? `${t.name}: its ACC` : t.name;
      if (t.type === "BOOL") o.append(h("span", "live-lamp"), document.createTextNode(t.name));
      else o.append(document.createTextNode(t.name), h("span", "v help-pg-val"));
      map.set(t.name, o);
      parts.push(o);
    }
    this.strip.replaceChildren(...parts);
    return { clock, tags: map };
  }

  /** While running: an input toggles (Shift: one scan), a transition whose steps are active fires. */
  private diagramClick(e: MouseEvent): void {
    const s = this.sim;
    if (!s) return;
    const t = e.target as Element | null;
    const input = t?.closest("[data-input]")?.getAttribute("data-input");
    if (input) {
      if (e.shiftKey) s.pulse(input);
      else s.toggle(input);
      this.renderSim();
      return;
    }
    const id = t?.closest(".qsfc-transition")?.getAttribute("data-id");
    const routine = t?.closest("[data-routine]")?.getAttribute("data-routine");
    if (!id || !routine) return;
    if (!s.fire(routine, id)) {
      s.scan();
      this.renderSim();
    }
  }

  private renderProblems(diags: readonly Diagnostic[]): void {
    if (!diags.length) {
      this.problems.replaceChildren(h("li", "ok", "No problems"));
      return;
    }
    this.problems.replaceChildren(
      ...diags.map((d) => {
        const li = h("li", d.severity);
        const b = button("", "help-pg-problem");
        b.innerHTML = `<b>${d.code}</b> line ${d.span.line}: ${escapeHtml(d.message)}${d.hint ? ` <span class="hint">${escapeHtml(d.hint)}</span>` : ""}`;
        b.addEventListener("click", () => this.editor.goTo(d.span.line, d.span.col, true));
        li.append(b);
        return li;
      }),
    );
  }

  destroy(): void {
    this.stop();
    window.clearTimeout(this.timer);
    this.editor.view.destroy();
  }
}

export function createHelp(root: HTMLElement, deps: HelpDeps): Help {
  let tab: HelpTab = "learning";
  const place: Record<HelpTab, string> = { learning: LESSONS[0]!.id, reference: REFERENCE[0]!.id, cheatsheet: "" };
  let playground: Playground | undefined;
  let open = false;
  let query = "";

  // ---- chrome ----
  const chrome = h("div", "help-chrome");
  const back = button("← Back to the editor", "help-back");
  back.addEventListener("click", () => close());
  const tabs = h("div", "help-tabs");
  tabs.setAttribute("role", "tablist");
  const tabButtons = new Map<HelpTab, HTMLButtonElement>();
  for (const [t, label] of [["learning", "Learning"], ["reference", "Reference"], ["cheatsheet", "Cheat sheet"]] as const) {
    const b = button(label, "help-tab");
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => show(t));
    tabButtons.set(t, b);
    tabs.append(b);
  }
  const print = button("Print / open as a page", "btn");
  print.addEventListener("click", () => {
    if (tab === "learning") deps.openPage(learningPage(), "qsfc-learning.html");
    else if (tab === "reference") deps.openPage(referencePage(), "qsfc-reference.html");
    else deps.openPage(deps.cheatsheetHtml, "qsfc-cheatsheet.html");
  });
  chrome.append(back, tabs, h("span", "sp"), print);

  const toc = h("nav", "help-toc");
  toc.setAttribute("aria-label", "Contents");
  const pageEl = h("main", "help-page");
  pageEl.tabIndex = -1;
  const cols = h("div", "help-cols");
  cols.append(toc, pageEl);
  root.replaceChildren(chrome, cols);
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest(".cm-tooltip-autocomplete")) {
      e.preventDefault();
      close();
    }
  });

  // ---- navigation ----
  function show(t: HelpTab, id?: string): void {
    tab = t;
    if (id !== undefined) place[t] = id;
    for (const [k, b] of tabButtons) {
      b.classList.toggle("on", k === t);
      b.setAttribute("aria-selected", String(k === t));
    }
    root.classList.toggle("help-sheet", t === "cheatsheet");
    renderToc();
    renderPage();
  }

  function tocLink(label: string, id: string, active: boolean, num?: number): HTMLLIElement {
    const li = h("li", active ? "on" : "");
    const b = button("", "help-toc-link");
    b.innerHTML = `${num !== undefined ? `<span class="n">${num}</span>` : ""}${escapeHtml(label)}`;
    if (active) b.setAttribute("aria-current", "page");
    b.addEventListener("click", () => show(tab, id));
    li.append(b);
    return li;
  }

  function renderToc(): void {
    if (tab === "cheatsheet") {
      toc.replaceChildren();
      return;
    }
    if (tab === "learning") {
      const ol = h("ol");
      LESSONS.forEach((l, i) => ol.append(tocLink(l.title, l.id, place.learning === l.id, i + 1)));
      toc.replaceChildren(h("div", "help-toc-h", "Learning qSFC"), ol);
      return;
    }
    const search = h("input", "help-search");
    search.type = "search";
    search.placeholder = "Search the reference";
    search.value = query;
    search.setAttribute("aria-label", "Search the reference");
    const list = h("div");
    const fill = (): void => {
      const found = new Set(searchReference(query).map((e) => e.id));
      list.replaceChildren();
      for (const g of REFERENCE_GROUPS) {
        const items = REFERENCE.filter((e) => e.group === g && found.has(e.id));
        if (!items.length) continue;
        const ul = h("ul");
        for (const e of items) ul.append(tocLink(e.title, e.id, place.reference === e.id));
        list.append(h("div", "help-toc-h", g), ul);
      }
      if (!query.trim() || "problems codes errors warnings".includes(query.trim().toLowerCase()) || /^[ew]\d/i.test(query.trim())) {
        const ul = h("ul");
        ul.append(tocLink("Every message, by code", "problems", place.reference === "problems"));
        list.append(h("div", "help-toc-h", "Problems"), ul);
      }
      if (!list.childElementCount) list.append(h("p", "help-muted", "Nothing found."));
    };
    search.addEventListener("input", () => {
      query = search.value;
      fill();
      const code = /^[ew]\d{3}$/i.test(query.trim()) ? query.trim().toUpperCase() : undefined;
      if (code && findProblem(code)) {
        place.reference = "problems";
        renderPage(code);
      }
    });
    fill();
    toc.replaceChildren(search, list);
  }

  function setPlayground(source: string, label: string): HTMLElement {
    playground?.destroy();
    playground = new Playground(source, deps, label);
    return playground.root;
  }

  function renderPage(problemCode?: string): void {
    playground?.destroy();
    playground = undefined;
    pageEl.replaceChildren();
    if (tab === "cheatsheet") {
      const frame = h("iframe", "help-sheet-frame");
      frame.title = "qSFC cheat sheet";
      frame.srcdoc = deps.cheatsheetHtml;
      pageEl.append(frame);
      return;
    }
    if (tab === "learning") renderLesson();
    else if (place.reference === "problems") renderProblems(problemCode);
    else renderEntry();
    pageEl.scrollTo(0, 0);
  }

  function renderLesson(): void {
    const i = Math.max(0, LESSONS.findIndex((l) => l.id === place.learning));
    const l = LESSONS[i]!;
    pageEl.append(h("div", "help-crumb", `Lesson ${i + 1} of ${LESSONS.length}`), h("h2", "", escapeHtml(l.title)), h("p", "help-lead", inline(l.lead)));
    if (l.sections) {
      // a walkthrough: the whole example in the editor, then its parts explained
      const open = button("Open the whole example in the editor", "btn primary");
      open.addEventListener("click", () => deps.openInEditor(l.example, l.title));
      const bar = h("div", "help-walk-open");
      bar.append(open, h("span", "", " then Simulate (F5) to run it while you read."));
      pageEl.append(bar);
      const toc = h("ol", "help-walk-toc");
      l.sections.forEach((sec, k) => {
        const b = button(sec.title, "help-link");
        b.addEventListener("click", () => pageEl.querySelector(`#walk-${k}`)?.scrollIntoView({ behavior: "smooth" }));
        const li = h("li");
        li.append(b);
        toc.append(li);
      });
      pageEl.append(toc);
      l.sections.forEach((sec, k) => {
        const title = h("h3", "help-walk-h", escapeHtml(sec.title));
        title.id = `walk-${k}`;
        pageEl.append(title);
        for (const t of sec.text) pageEl.append(h("p", "", inline(t)));
        if (sec.code) pageEl.append(h("div", "", codeHtml(sec.code)));
      });
    } else pageEl.append(setPlayground(l.example, l.title));
    const sum = h("div", "help-summary");
    for (const [c, t] of l.summary) sum.append(h("code", "", escapeHtml(c)), h("span", "", inline(t)));
    pageEl.append(sum);
    const tryBox = h("div", "help-try");
    tryBox.append(h("h3", "", "Try this"));
    const ol = h("ol");
    for (const t of l.tries) {
      const li = h("li", "", inline(t.prompt));
      if (t.solution) {
        const sol = h("div", "help-solution", codeHtml(t.solution));
        sol.hidden = true;
        const b = button("Show a solution", "btn help-sol");
        b.addEventListener("click", () => {
          sol.hidden = !sol.hidden;
          b.textContent = sol.hidden ? "Show a solution" : "Hide the solution";
        });
        li.append(" ", b, sol);
      }
      ol.append(li);
    }
    tryBox.append(ol);
    pageEl.append(tryBox);
    const pager = h("div", "help-pager");
    const prev = LESSONS[i - 1];
    const next = LESSONS[i + 1];
    const link = (l2: typeof prev, label: string, cls: string): HTMLElement => {
      if (!l2) return h("span");
      const b = button(label, `help-link ${cls}`);
      b.addEventListener("click", () => show("learning", l2.id));
      return b;
    };
    pager.append(link(prev, `← ${prev?.title ?? ""}`, "prev"), link(next, `${next?.title ?? ""} →`, "next"));
    pageEl.append(pager);
  }

  function renderEntry(): void {
    const e = findEntry(place.reference) ?? REFERENCE[0]!;
    pageEl.append(h("div", "help-crumb", `Reference · ${escapeHtml(e.group)}`), h("h2", "", escapeHtml(e.title)), h("p", "help-lead", inline(e.description)), h("div", "", codeHtml(e.syntax)));
    if (e.example) pageEl.append(setPlayground(e.example, e.title));
    pageEl.append(h("h3", "", "Rules"));
    const ul = h("ul", "help-rules");
    for (const r of e.rules) ul.append(h("li", "", inline(r)));
    pageEl.append(ul);
    if (e.problems.length) {
      pageEl.append(h("h3", "", "Problems you may see"));
      const table = h("table", "help-codes");
      for (const c of e.problems) {
        const p = findProblem(c);
        const tr = h("tr");
        const ex = button("example", "help-link");
        ex.addEventListener("click", () => {
          place.reference = "problems";
          renderToc();
          renderPage(c);
        });
        tr.append(h("td", "", `<b>${c}</b>`), h("td", "", p ? inline(p.what) : ""), h("td", "", ""));
        tr.lastElementChild!.append(ex);
        table.append(tr);
      }
      pageEl.append(table);
    }
    if (e.see.length) {
      const p = h("p", "help-also", "See also: ");
      e.see.forEach((id, k) => {
        const s = findEntry(id);
        if (!s) return;
        if (k) p.append(" · ");
        const b = button(s.title, "help-link");
        b.addEventListener("click", () => show("reference", id));
        p.append(b);
      });
      pageEl.append(p);
    }
  }

  function renderProblems(code?: string): void {
    const first = (code && findProblem(code)) || PROBLEM_GROUPS[0]!.items[0]!;
    pageEl.append(
      h("div", "help-crumb", "Reference · Problems"),
      h("h2", "", "Every message, by code"),
      h("p", "help-lead", "Click <b>Show</b> to see a chart that gives the message, and the same chart corrected."),
    );
    const current = h("div", "help-problem-now");
    const pair = h("div", "help-fixpair");
    /** A problem shown: what it means, its fix, its entries; its example beside the example corrected. */
    const showNow = (c: string): void => {
      const p = findProblem(c)!;
      current.innerHTML = `<b>${p.code}</b> ${inline(p.what)} <span class="help-muted">Fix: ${inline(p.fix)}</span>${p.exportOnly ? ' <span class="help-muted">(shown when exporting)</span>' : ""}`;
      // the Reference entries this code belongs to
      const entries = REFERENCE.filter((e) => e.problems.includes(p.code));
      if (entries.length) {
        const see = h("div", "help-also", "See: ");
        entries.forEach((e, k) => {
          if (k) see.append(" · ");
          const b = button(e.title, "help-link");
          b.addEventListener("click", () => show("reference", e.id));
          see.append(b);
        });
        current.append(see);
      }
      const ds = compileExample(p.example).diagnostics.filter((d) => d.code === p.code);
      const bad = new Set(ds.flatMap((d) => lineRange(d.span.line, d.span.endLine ?? d.span.line)));
      const left = h("div", "help-fixpane help-fixpane-bad");
      left.append(h("div", "help-fixpane-title", "With the problem"));
      left.insertAdjacentHTML("beforeend", markedCode(p.example, bad, "ln-bad"));
      for (const d of ds) left.append(h("div", "help-fixpane-msg", `<b>${p.code}</b> line ${d.span.line}: ${inline(d.message)}`));
      if (!ds.length && p.exportOnly) left.append(h("div", "help-fixpane-msg", "Shown when exporting, not while editing."));
      const right = h("div", "help-fixpane help-fixpane-good");
      right.append(h("div", "help-fixpane-title", "Corrected"));
      const fixed = PROBLEM_FIXES[p.code];
      if (fixed !== undefined) {
        right.insertAdjacentHTML("beforeend", markedCode(fixed, changedLines(p.example, fixed), "ln-good"));
        const open = button("Open in the editor", "help-link");
        open.addEventListener("click", () => deps.openInEditor(fixed, `${p.code} corrected`));
        right.append(open);
      } else right.append(h("div", "help-fixpane-msg", inline(p.fix)));
      pair.replaceChildren(left, right);
    };
    showNow(first.code);
    pageEl.append(current, pair);
    for (const g of PROBLEM_GROUPS) {
      pageEl.append(h("h3", "", escapeHtml(g.title)));
      const table = h("table", "help-codes");
      for (const p of g.items) {
        const tr = h("tr", p.code === first.code ? "on" : "");
        tr.dataset["code"] = p.code;
        const showIt = button("Show", "help-link");
        showIt.addEventListener("click", () => {
          showNow(p.code);
          for (const row of pageEl.querySelectorAll<HTMLElement>("tr[data-code]")) row.classList.toggle("on", row.dataset["code"] === p.code);
          pageEl.firstElementChild?.scrollIntoView({ block: "start", behavior: "smooth" });
        });
        tr.append(h("td", "", `<b>${p.code}</b>`), h("td", "", inline(p.what)), h("td", "help-muted", inline(p.fix)), h("td"));
        tr.lastElementChild!.append(showIt);
        table.append(tr);
      }
      pageEl.append(table);
    }
    if (code) current.scrollIntoView({ block: "start" });
  }

  // ---- open / close ----
  function openHelp(t: HelpTab, id?: string): void {
    if (id !== undefined && t === "learning" && !findLesson(id)) id = undefined;
    root.hidden = false;
    open = true;
    document.body.classList.add("help-open");
    show(t, id);
    (tabButtons.get(t) ?? back).focus();
  }

  function close(): void {
    if (!open) return;
    playground?.destroy();
    playground = undefined;
    root.hidden = true;
    open = false;
    document.body.classList.remove("help-open");
    deps.onClose();
  }

  function openProblem(code: string): void {
    root.hidden = false;
    open = true;
    document.body.classList.add("help-open");
    tab = "reference";
    place.reference = "problems";
    for (const [k, b] of tabButtons) {
      b.classList.toggle("on", k === tab);
      b.setAttribute("aria-selected", String(k === tab));
    }
    root.classList.remove("help-sheet");
    renderToc();
    renderPage(findProblem(code) ? code : undefined);
    (tabButtons.get(tab) ?? back).focus();
  }

  return {
    open: openHelp,
    openProblem,
    close,
    get isOpen() {
      return open;
    },
  };
}

/** A number as the strip shows it: whole numbers as is, others with two decimals. */
function fmtValue(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

const lineRange = (from: number, to: number): number[] => Array.from({ length: Math.max(1, to - from + 1) }, (_, k) => from + k);

/** A chart's code as Help shows it, its `marked` lines (1-based) with class `cls`. */
function markedCode(source: string, marked: ReadonlySet<number>, cls: string): string {
  const lines = codeHtml(source).replace(/^<pre class="help-code">|<\/pre>$/g, "").split("\n");
  return `<pre class="help-code help-lines">${lines.map((l, k) => `<span class="ln${marked.has(k + 1) ? ` ${cls}` : ""}">${l || " "}</span>`).join("")}</pre>`;
}

/** The lines of `after` (1-based) that aren't in `before`: what the correction changed. */
function changedLines(before: string, after: string): Set<number> {
  const a = before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  // longest common subsequence of lines: the lines of `after` outside it changed
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const kept = new Set<number>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      kept.add(j + 1);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return new Set(b.map((_, k) => k + 1).filter((n) => !kept.has(n)));
}
