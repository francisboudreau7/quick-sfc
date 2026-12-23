/**
 * The qSFC code editor: CodeMirror 6 with the qSFC tokenizer (app/highlight.ts), lint
 * underlines from the compiler's diagnostics, and completion from app/complete.ts.
 * main.ts owns the compile loop; this module only wires CodeMirror.
 */
import { autocompletion, completionKeymap, snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, indentService, StreamLanguage, syntaxHighlighting, type StringStream } from "@codemirror/language";
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  Decoration,
  drawSelection,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SimView } from "./simview.js";
import { tags as t } from "@lezer/highlight";
import type { Diagnostic } from "../src/model/diagnostics.js";
import { completeLine, type CompletionInfo } from "./complete.js";
import {
  blocksAfter,
  headerOf,
  indentAfter,
  indentStructure,
  ioStateAfter,
  ladderTokens,
  lineKind,
  ROLE_STYLE,
  structureMark,
  TIME_MEMBERS,
  tokenizeLine,
  tokenRole,
  type BlockStack,
  type LadderToken,
  type Token,
} from "./highlight.js";
import { spanToRange } from "./nav.js";
import { ladderEditing, ladderInfo, lineUpFix, rungMark } from "./ladder-cm.js";
import { LADDER_SNIPPETS, SNIPPETS, snippetContext, snippetLine, snippetTemplate, templateText, usedNames } from "./snippets.js";

interface LineState {
  line: string | undefined;
  toks: Token[];
  /** The current line is inside an `io … end` block (SPEC §7.6). */
  ioHere: boolean;
  /** The next line is. */
  ioNext: boolean;
  /** Open io / controller / select / parallel blocks at the start of the current line, and after it. */
  blocksHere: BlockStack;
  blocksNext: BlockStack;
  /** The current line / the next line is in a `ladder` routine: rungs get their own roles. */
  ladderHere: boolean;
  ladderNext: boolean;
  /** The current line's ladder pieces, when it is a rung line. */
  ltoks: LadderToken[] | undefined;
}

const qsfcLanguage = StreamLanguage.define<LineState>({
  name: "qsfc",
  startState: () => ({ line: undefined, toks: [], ioHere: false, ioNext: false, blocksHere: [], blocksNext: [], ladderHere: false, ladderNext: false, ltoks: undefined }),
  copyState: (s) => ({ ...s }),
  token(stream: StringStream, state: LineState): string | null {
    if (stream.sol()) {
      state.ioHere = state.ioNext;
      state.ioNext = ioStateAfter(stream.string, state.ioHere);
      state.blocksHere = state.blocksNext;
      state.blocksNext = blocksAfter(stream.string, state.blocksHere);
      const h = headerOf(stream.string);
      state.ladderHere = state.ladderNext && !h;
      if (h) state.ladderNext = h.keyword === "ladder";
      if (lineKind(stream.string).kind === "test") state.ladderHere = state.ladderNext = false;
    }
    if (stream.sol() || state.line !== stream.string) {
      state.line = stream.string;
      state.toks = tokenizeLine(stream.string, { inIo: state.ioHere });
      // a rung line (not a `tag` line or a header): colored as in docs/mockups/ladder-colors (A)
      state.ltoks = state.ladderHere && !/^\s*tag\b/i.test(stream.string) ? ladderTokens(stream.string) : undefined;
    }
    const pos = stream.pos;
    if (state.ltoks) {
      const lt = state.ltoks.find((x) => x.to > pos);
      if (!lt) {
        stream.skipToEnd();
        return null;
      }
      if (lt.from > pos) {
        stream.pos = lt.from;
        return null;
      }
      stream.pos = lt.to;
      return ROLE_STYLE[lt.role];
    }
    const tok = state.toks.find((x) => x.to > pos);
    if (!tok) {
      stream.skipToEnd();
      return null;
    }
    if (tok.from > pos) {
      stream.pos = tok.from;
      return null;
    }
    stream.pos = tok.to;
    // colored by role (what the word does in the chart), see app/highlight.ts
    const top = state.blocksHere[state.blocksHere.length - 1];
    return ROLE_STYLE[tokenRole(tok.kind, stream.string.slice(tok.from, tok.to), stream.string, top)];
  },
  languageData: { commentTokens: { line: "//" }, indentOnInput: /^\s*(?:--|\||end\b|(?:step|init)\s)/i },
});

/**
 * Indentation (app/highlight.ts): a new line follows the line above (indentAfter); a
 * structure line being re-indented (indentOnInput, below) lines up with its step or branch.
 */
const qsfcIndent = indentService.of((ctx, pos) => {
  const doc = ctx.state.doc;
  // ladder rows line up by column (Phase 5d): the ladder aids place them, not the SFC indent
  if (ctx.state.field(ladderInfo, false)?.mask[doc.lineAt(pos).number - 1] && ctx.simulatedBreak !== pos) return null;
  const above = (fromLine: number): string[] => {
    const out: string[] = [];
    for (let n = fromLine; n >= 1 && out.length < 400; n--) {
      const text = doc.line(n).text;
      if (text.trim() !== "") out.push(text);
    }
    return out;
  };
  if (ctx.simulatedBreak === pos) {
    // Enter: the text before the break is the line above the new one.
    const before = ctx.lineAt(pos, -1);
    if (before.text.trim() !== "") return indentAfter(before.text, ctx.unit);
    return indentAfter(above(doc.lineAt(before.from).number - 1)[0], ctx.unit);
  }
  const line = doc.lineAt(pos);
  const prev = above(line.number - 1);
  return indentStructure(line.text, prev, ctx.unit) ?? indentAfter(prev[0], ctx.unit);
});

/** Whether line `n` is inside a `test … end` block (SPEC §7.8). */
function inTest(doc: { line(n: number): { text: string } }, n: number): boolean {
  for (let i = n - 1; i >= 1; i--) {
    const k = lineKind(doc.line(i).text).kind;
    if (k === "test") return true;
    if (k !== "action" && k !== "blank" && k !== "comment") return false;
  }
  return false;
}

/**
 * Routine header lines (`sfc x`, `st x`) that start a second (or later) routine get a dashed
 * separator above them; a file with one routine looks as before.
 */
const headerLine = Decoration.line({ class: "cm-qsfc-header" });
function headerDecorations(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  let seen = false; // a routine started above (a header, or steps without a header)
  let inIo = false; // inside an `io … end` block (not a routine)
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const wasIo = inIo;
    inIo = ioStateAfter(line.text, inIo);
    if (inIo || (wasIo && lineKind(line.text).kind === "end")) continue;
    const h = headerOf(line.text);
    if (h || lineKind(line.text).kind === "test") {
      if (h?.keyword === "program") continue;
      if (seen) b.add(line.from, line.from, headerLine);
      seen = true;
    } else if (!seen && !["blank", "comment", "tag", "meta", "action"].includes(lineKind(line.text).kind)) {
      seen = true;
    }
  }
  return b.finish();
}
const routineHeaders = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = headerDecorations(view);
    }
    update(u: ViewUpdate): void {
      if (u.docChanged) this.decorations = headerDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

/**
 * One style per role (app/highlight.ts ROLE_STYLE); the colors are CSS variables set per scheme
 * (View → Colors: Vivid, Color-blind safe, Classic) in app/styles.css. Tags and members have no
 * color of their own, so a step reference mark (stepRefs below) colors them from outside.
 */
const qsfcHighlight = HighlightStyle.define([
  { tag: t.keyword, color: "var(--syn-decl)", fontWeight: "var(--syn-decl-w)" },
  { tag: t.attributeName, color: "var(--syn-declname)", fontWeight: "700" },
  { tag: t.definitionKeyword, color: "var(--syn-stepkw)", fontWeight: "700" },
  { tag: t.definition(t.variableName), color: "var(--syn-stepdef)", fontWeight: "600" },
  { tag: t.special(t.variableName), color: "var(--syn-target)", fontWeight: "var(--syn-ref-w)" },
  { tag: t.controlKeyword, color: "var(--syn-trans)", fontWeight: "700" },
  { tag: t.labelName, color: "var(--syn-label)", fontWeight: "600" },
  { tag: t.moduleKeyword, color: "var(--syn-branch)", fontWeight: "700" },
  { tag: t.modifier, color: "var(--syn-action)", fontWeight: "700" },
  { tag: t.unit, color: "var(--syn-time)", fontWeight: "var(--syn-time-w)", fontStyle: "var(--syn-time-style)" },
  { tag: t.number, color: "var(--syn-value)", fontStyle: "var(--syn-value-style)" },
  { tag: t.logicOperator, color: "var(--syn-logic)", fontWeight: "700" },
  { tag: t.operatorKeyword, color: "var(--syn-stctl)", fontWeight: "700" },
  { tag: t.function(t.variableName), color: "var(--syn-func)", fontStyle: "italic" },
  { tag: t.typeName, color: "var(--syn-type)" },
  { tag: t.url, color: "var(--syn-type)" },
  { tag: t.lineComment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.operator, color: "var(--syn-op)" },
]);

// ---- step references: a step's name is colored wherever it is used (`fill.X`, SFR(…, fill)) ----

const setStepNames = StateEffect.define<ReadonlySet<string>>();
const stepNamesField = StateField.define<ReadonlySet<string>>({
  create: () => new Set(),
  update: (value, tr) => {
    for (const e of tr.effects) if (e.is(setStepNames)) return e.value;
    return value;
  },
});

const stepRefMark = Decoration.mark({ class: "qsfc-stepref" });
const stepTimeMark = Decoration.mark({ class: "qsfc-steptime" });
const stepMemberMark = Decoration.mark({ class: "qsfc-stepmember" });

function stepRefDecorations(view: EditorView): DecorationSet {
  const names = view.state.field(stepNamesField);
  const builder = new RangeSetBuilder<Decoration>();
  if (!names.size) return builder.finish();
  const doc = view.state.doc;
  let inIo = false;
  for (const { from, to } of view.visibleRanges) {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      if (!/[A-Za-z_]/.test(line.text)) continue;
      const toks = tokenizeLine(line.text, { inIo });
      inIo = ioStateAfter(line.text, inIo);
      for (let i = 0; i < toks.length; i++) {
        const tk = toks[i]!;
        if (tk.kind !== "ident" || !names.has(line.text.slice(tk.from, tk.to).toLowerCase())) continue;
        const prev = toks[i - 1];
        if (prev && prev.kind === "punct" && line.text.slice(prev.from, prev.to) === ".") continue;
        builder.add(line.from + tk.from, line.from + tk.to, stepRefMark);
        const dot = toks[i + 1];
        const member = toks[i + 2];
        if (dot && member && dot.kind === "punct" && line.text.slice(dot.from, dot.to) === "." && member.kind === "member") {
          const m = line.text.slice(member.from, member.to);
          builder.add(line.from + member.from, line.from + member.to, TIME_MEMBERS.test(m) ? stepTimeMark : stepMemberMark);
          i += 2;
        }
      }
    }
  }
  return builder.finish();
}

const stepRefs = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = stepRefDecorations(view);
    }
    update(u: ViewUpdate): void {
      const namesChanged = u.transactions.some((tr) => tr.effects.some((e) => e.is(setStepNames)));
      if (u.docChanged || u.viewportChanged || namesChanged) this.decorations = stepRefDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---- simulation (Phase 4e): the active steps' lines and their action lines ----

const setSimLines = StateEffect.define<{ steps: readonly number[]; actions: readonly number[] }>();
const simStepLine = Decoration.line({ class: "qsfc-sim-step" });
const simActionLine = Decoration.line({ class: "qsfc-sim-action" });
const simLinesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setSimLines)) continue;
      const doc = tr.state.doc;
      const marks = [
        ...e.value.steps.map((n) => ({ n, d: simStepLine })),
        ...e.value.actions.map((n) => ({ n, d: simActionLine })),
      ]
        .filter((m) => m.n >= 1 && m.n <= doc.lines)
        .sort((a, b) => a.n - b.n);
      const b = new RangeSetBuilder<Decoration>();
      let last = -1;
      for (const m of marks) {
        if (m.n === last) continue;
        last = m.n;
        const from = doc.line(m.n).from;
        b.add(from, from, m.d);
      }
      return b.finish();
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---- values in the code while simulating (app/simview.ts; docs/mockups/values) ----

class SimChipWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string,
  ) {
    super();
  }
  override eq(o: SimChipWidget): boolean {
    return o.text === this.text && o.cls === this.cls;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = `sv-chip ${this.cls}`;
    el.textContent = this.text;
    if (this.cls === "sv-stop") el.title = "Power stops here";
    return el;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const setSimView = StateEffect.define<SimView | null>();
const simViewField = StateField.define<{ deco: DecorationSet; on: boolean }>({
  create: () => ({ deco: Decoration.none, on: false }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setSimView)) continue;
      const v = e.value;
      if (!v) return { deco: Decoration.none, on: false };
      const doc = tr.state.doc;
      const at = (line: number, col: number): number | undefined => {
        if (line < 1 || line > doc.lines) return undefined;
        const l = doc.line(line);
        return Math.min(l.from + col, l.to);
      };
      const ranges = [];
      for (const r of v.rails) {
        const a = at(r.line, 0);
        if (a !== undefined) ranges.push(Decoration.line({ class: "sv-rail", attributes: { style: `--rail: ${r.col}` } }).range(a));
      }
      for (const m of v.marks) {
        const a = at(m.line, m.from);
        const b = at(m.line, m.to);
        if (a !== undefined && b !== undefined && b > a) ranges.push(Decoration.mark({ class: m.cls }).range(a, b));
      }
      for (const c of v.chips) {
        const a = at(c.line, c.at);
        if (a !== undefined) ranges.push(Decoration.widget({ widget: new SimChipWidget(c.text, c.cls), side: 1 }).range(a));
      }
      return { deco: Decoration.set(ranges, true), on: true };
    }
    return tr.docChanged ? { ...value, deco: value.deco.map(tr.changes) } : value;
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), EditorView.editorAttributes.from(f, (v): Record<string, string> => (v.on ? { class: "qsfc-simvals" } : {}))],
});

// ---- S / T column (View → Structure column): what each line is in the chart ----

class StructureMarker extends GutterMarker {
  constructor(readonly mark: string) {
    super();
  }
  override eq(other: StructureMarker): boolean {
    return other.mark === this.mark;
  }
  override toDOM(): Node {
    const span = document.createElement("span");
    const m = this.mark;
    span.className = `qsfc-st-mark ${m === "S" || m === "S0" ? "st-step" : m === "T" ? "st-trans" : "st-branch"}${m === "S0" ? " st-init" : ""}`;
    span.textContent = m === "S0" ? "S" : m === "|" ? "┆" : m === "=" ? "═" : m;
    if (m === "S0") span.title = "Initial step";
    return span;
  }
}
const STRUCTURE_MARKS = new Map(["S", "S0", "T", "|", "="].map((m) => [m, new StructureMarker(m)] as const));

/** Ladder lines (Phase 5d): the rung number on a rung's first line, a dotted line on its rows. */
class RungMarker extends GutterMarker {
  constructor(readonly mark: string) {
    super();
  }
  override eq(other: RungMarker): boolean {
    return other.mark === this.mark;
  }
  override toDOM(): Node {
    const span = document.createElement("span");
    span.className = `qsfc-st-mark st-rung${this.mark === "┆" ? " st-rung-row" : ""}`;
    span.textContent = this.mark;
    if (this.mark !== "┆") span.title = `Rung ${this.mark}`;
    return span;
  }
}
const rungMarkers = new Map<string, RungMarker>();

const structureColumn = gutter({
  class: "qsfc-st-gutter",
  lineMarker: (view, line) => {
    const n = view.state.doc.lineAt(line.from).number;
    const rung = rungMark(view.state, n);
    if (rung !== undefined) {
      if (!rung) return null;
      let m = rungMarkers.get(rung);
      if (!m) rungMarkers.set(rung, (m = new RungMarker(rung)));
      return m;
    }
    return STRUCTURE_MARKS.get(structureMark(view.state.doc.lineAt(line.from).text)) ?? null;
  },
  lineMarkerChange: (u) => u.docChanged,
  initialSpacer: () => STRUCTURE_MARKS.get("S")!,
});

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--surface)", color: "var(--text)", fontSize: "13.5px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--text)", padding: "6px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
  "&.cm-focused": { outline: "none" },
  ".cm-gutters": { backgroundColor: "var(--surface-2)", color: "var(--muted)", borderRight: "1px solid var(--border)" },
  ".qsfc-st-gutter .cm-gutterElement": { padding: "0 3px 0 6px", fontWeight: "700", fontSize: "11.5px", textAlign: "center", minWidth: "14px" },
  ".qsfc-st-mark.st-step": { color: "var(--syn-step)" },
  ".qsfc-st-mark.st-init": { textDecoration: "underline", textUnderlineOffset: "2px" },
  ".qsfc-st-mark.st-trans": { color: "var(--syn-trans)" },
  ".qsfc-st-mark.st-branch": { color: "var(--syn-branch)", opacity: "0.8" },
  ".qsfc-st-mark.st-rung": { color: "var(--syn-time, #0e7490)" },
  ".qsfc-st-mark.st-rung-row": { opacity: "0.6", fontWeight: "400" },
  ".qsfc-sim-step": { backgroundColor: "var(--sim-step-bg)", boxShadow: "inset 3px 0 0 var(--sim-on)" },
  ".qsfc-sim-action": { backgroundColor: "var(--sim-action-bg)" },
  ".qsfc-stepref": { color: "var(--syn-ref)", fontWeight: "var(--syn-ref-w)" },
  ".qsfc-stepmember": { color: "var(--syn-ref-member)" },
  ".qsfc-steptime": { color: "var(--syn-ref-time)", fontStyle: "var(--syn-time-style)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--accent-soft)", color: "var(--text)" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-line.cm-qsfc-header": { borderTop: "1px dashed var(--border-strong)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--selection) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--selection-match)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--selection-match)", outline: "1px solid var(--border-strong)" },
  ".cm-tooltip": {
    backgroundColor: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "6px",
    boxShadow: "var(--pop)", overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--mono)", fontSize: "13px", maxHeight: "16em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--on-accent)" },
  ".cm-tooltip-autocomplete ul li[aria-selected] .cm-completionDetail": { color: "var(--on-accent)" },
  ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal", marginLeft: "1em", fontFamily: "system-ui, sans-serif", fontSize: "12px" },
  ".cm-completionInfo": { padding: "6px 9px", fontSize: "12.5px", maxWidth: "320px" },
  ".cm-completionInfo pre.qsfc-snippet-preview": { margin: 0, fontFamily: "var(--mono)", fontSize: "12px", lineHeight: "1.4", whiteSpace: "pre" },
  ".cm-snippetField": { backgroundColor: "var(--selection-match)" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-diagnostic": { padding: "5px 9px", fontSize: "13px", maxWidth: "460px" },
  ".cm-diagnostic-error": { borderLeft: "4px solid var(--err)" },
  ".cm-diagnostic-warning": { borderLeft: "4px solid var(--warn-line)" },
  ".cm-diagnostic .qsfc-diag-code": { fontFamily: "var(--mono)", fontWeight: "600", marginRight: "6px" },
  ".cm-diagnostic-error .qsfc-diag-code": { color: "var(--err)" },
  ".cm-diagnostic-warning .qsfc-diag-code": { color: "var(--warn)" },
  ".cm-diagnostic .qsfc-diag-hint": { display: "block", color: "var(--muted)", marginTop: "2px" },
  ".cm-lintRange-error": {
    backgroundImage: "none", textDecoration: "underline wavy var(--err)", textUnderlineOffset: "3px", textDecorationSkipInk: "none",
  },
  ".cm-lintRange-warning": {
    backgroundImage: "none", textDecoration: "underline wavy var(--warn-line)", textUnderlineOffset: "3px", textDecorationSkipInk: "none",
  },
  ".cm-lint-marker": { width: "0.8em", height: "0.8em" },
  ".cm-panels": { backgroundColor: "var(--toolbar)", color: "var(--text)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-search input, .cm-search button": { fontSize: "12.5px" },
  ".cm-textfield": { backgroundColor: "var(--surface)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: "4px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--surface)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: "4px" },
  ".cm-searchMatch": { backgroundColor: "var(--warn-soft)", outline: "1px solid var(--warn-line)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--selection)" },
});

export interface EditorCallbacks {
  /** The text changed (user edit or setText). */
  onChange(): void;
  /** The cursor moved to another line (1-based), or the selection changed. */
  onCursor(line: number, col: number): void;
  /** Current completion data (from the last compile). */
  completionInfo(): CompletionInfo;
  /**
   * Go to definition (F12, Ctrl+click): where the name at `pos` (0-based in `lineText`)
   * is defined, as a 1-based line and column, or undefined.
   */
  definition?(lineText: string, pos: number): { line: number; col: number } | undefined;
  /** F2: rename the name at the cursor (1-based line and column). */
  rename?(line: number, col: number): void;
}

export interface Editor {
  view: EditorView;
  getText(): string;
  /** Replaces the whole text. `resetHistory` starts a fresh undo history (opening a file). */
  setText(text: string, resetHistory?: boolean): void;
  setReadOnly(readOnly: boolean): void;
  setDiagnostics(diags: readonly Diagnostic[]): void;
  /** Cursor to 1-based line and column; scrolls it into view and focuses the editor. */
  goTo(line: number, col?: number, focus?: boolean): void;
  /** Replaces the text by as many lines, changing only what differs in each: one change to undo. */
  changeLines(lines: readonly string[]): void;
  /** Selects from (line, col) to (line, endCol) (1-based, end exclusive) and scrolls it into view. */
  select(line: number, col: number, endCol: number, focus?: boolean): void;
  /** Writes a CodeMirror snippet template on line `line` (1-based), replacing what follows its indentation. */
  insertSnippet(template: string, line: number): void;
  /** The document's lines. */
  lines(): string[];
  focus(): void;
  /** Step names of the program (lower case), colored wherever they are used. */
  setStepNames(names: Iterable<string>): void;
  /** View → Structure column: the S / T column left of the line numbers. */
  setStructureColumn(on: boolean): void;
  /** Simulation: light up the active steps' lines and their action lines (empty lists: none). */
  setSimLines(steps: readonly number[], actions: readonly number[]): void;
  /** Values, NOT contacts, power lines and rails while simulating; null clears them. */
  setSimView(view: SimView | null): void;
}

function renderDiag(d: Diagnostic): () => Node {
  return () => {
    const box = document.createElement("div");
    const code = document.createElement("span");
    code.className = "qsfc-diag-code";
    code.textContent = d.code;
    box.append(code, document.createTextNode(d.message));
    if (d.hint) {
      const hint = document.createElement("span");
      hint.className = "qsfc-diag-hint";
      hint.textContent = `hint: ${d.hint}`;
      box.append(hint);
    }
    return box;
  };
}

/** The S / T column of new editors (main.ts sets it from View → Structure column). */
let structureColumnDefault = true;
export function setStructureColumnDefault(on: boolean): void {
  structureColumnDefault = on;
}

export function createEditor(parent: HTMLElement, cb: EditorCallbacks, extraKeys: Extension = []): Editor {
  const readOnly = new Compartment();
  const stColumn = new Compartment();
  let stOn = structureColumnDefault;
  let stepNames: ReadonlySet<string> = new Set();
  let lastLine = -1;
  let lastCol = -1;

  /**
   * Snippets (app/snippets.ts) at the start of a line where a step can start (or after the
   * last step): "snippet: timeout → fault"…, inserted with Tab fields.
   */
  const snippetOptions = (ctx: CompletionContext, lineNumber: number, text: string, pos: number): Completion[] => {
    if (!snippetLine(text, pos)) return [];
    if (pos === /^[ \t]*/.exec(text)![0].length && !ctx.explicit) return [];
    const preview = (template: string) => () => {
      const pre = document.createElement("pre");
      pre.className = "qsfc-snippet-preview";
      pre.textContent = templateText(template);
      return pre;
    };
    // in a ladder routine: whole rungs (seal-in, timer, counter…)
    if (ctx.state.field(ladderInfo, false)?.mask[lineNumber - 1]) {
      return LADDER_SNIPPETS.map((def): Completion => {
        const template = def.lines.join("\n");
        return { label: `snippet: ${def.label}`, detail: def.detail, type: "text", boost: -4, apply: snippet(template), info: preview(template) };
      });
    }
    const lines = ctx.state.doc.toJSON();
    const where = snippetContext(lines, lineNumber - 1);
    if (!where) return [];
    const used = usedNames(lines, lineNumber - 1);
    return SNIPPETS.map((def): Completion => {
      const template = snippetTemplate(def, where, used);
      return {
        label: `snippet: ${def.label}`,
        detail: def.detail,
        type: "text",
        boost: -4,
        apply: snippet(template),
        info: preview(template),
      };
    });
  };

  const source = (ctx: CompletionContext): CompletionResult | null => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const pos = ctx.pos - line.from;
    const r = completeLine(line.text, pos, cb.completionInfo(), { explicit: ctx.explicit, lineNumber: line.number, inTest: inTest(ctx.state.doc, line.number) });
    const options: Completion[] = (r?.options ?? []).map((o) => {
      const c: Completion = { label: o.label, type: o.type };
      if (o.detail) c.detail = o.detail;
      if (o.info) c.info = o.info;
      if (o.apply) c.apply = o.apply;
      if (o.boost !== undefined) c.boost = o.boost;
      return c;
    });
    const lead = /^[ \t]*/.exec(line.text)![0].length;
    let from = r?.from;
    let to = r?.to;
    if (!r || r.from === lead) {
      const snippets = snippetOptions(ctx, line.number, line.text, pos);
      if (snippets.length) {
        options.push(...snippets);
        from = lead;
        to = pos;
      }
    }
    if (options.length === 0 || from === undefined || to === undefined) return null;
    return { from: line.from + from, to: line.from + to, options, validFor: /^\w*$/ };
  };

  /** Jumps to the definition of the name at document offset `pos`. True when it did. */
  const goToDefinition = (pos: number): boolean => {
    const line = view.state.doc.lineAt(pos);
    const at = cb.definition?.(line.text, pos - line.from);
    if (!at) return false;
    editor.goTo(at.line, at.col, true);
    return true;
  };

  const extensions = (): Extension[] => [
      extraKeys,
      ladderEditing(),
      stColumn.of(stOn ? structureColumn : []),
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      bracketMatching(),
      indentOnInput(),
      highlightActiveLine(),
      routineHeaders,
      highlightSelectionMatches(),
      search({ top: true }),
      lintGutter(),
      stepNamesField.init(() => stepNames),
      simLinesField,
      simViewField,
      stepRefs,
      qsfcLanguage,
      qsfcIndent,
      syntaxHighlighting(qsfcHighlight),
      autocompletion({ override: [source], icons: false, activateOnTypingDelay: 40 }),
      keymap.of([
        ...completionKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...lintKeymap,
        { key: "Mod-/", run: toggleComment },
        { key: "F12", run: (v) => goToDefinition(v.state.selection.main.head) },
        {
          key: "F2",
          run: (v) => {
            if (!cb.rename) return false;
            const head = v.state.selection.main.head;
            const line = v.state.doc.lineAt(head);
            cb.rename(line.number, head - line.from + 1);
            return true;
          },
        },
        indentWithTab,
      ]),
      readOnly.of(EditorState.readOnly.of(false)),
      theme,
      EditorView.domEventHandlers({
        mousedown(e, v) {
          // Ctrl+click (Cmd+click) on a routine name or a jump target: go to its definition.
          if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null || !goToDefinition(pos)) return false;
          e.preventDefault();
          return true;
        },
      }),
      EditorView.contentAttributes.of({ "aria-label": "qSFC source", spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) cb.onChange();
        if (u.docChanged || u.selectionSet) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          const col = head - line.from + 1;
          if (line.number !== lastLine || col !== lastCol) {
            lastLine = line.number;
            lastCol = col;
            cb.onCursor(line.number, col);
          }
        }
      }),
  ];
  const view = new EditorView({ state: EditorState.create({ doc: "", extensions: extensions() }), parent });

  const editor: Editor = {
    view,
    getText: () => view.state.doc.toString(),
    setText(text, resetHistory = false) {
      if (resetHistory) {
        const ro = view.state.readOnly;
        view.setState(EditorState.create({ doc: text, extensions: extensions() }));
        if (ro) editor.setReadOnly(true);
        lastLine = 1;
        lastCol = 1;
        cb.onChange();
        cb.onCursor(1, 1);
        return;
      }
      const head = Math.min(view.state.selection.main.head, text.length);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: EditorSelection.cursor(head) });
    },
    setReadOnly(ro) {
      view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(ro)) });
      view.dom.classList.toggle("cm-readonly", ro);
    },
    setDiagnostics(diags) {
      const doc = view.state.doc;
      const lineFn = (n: number): { from: number; text: string } | undefined => {
        if (n < 1 || n > doc.lines) return undefined;
        const l = doc.line(n);
        return { from: l.from, text: l.text };
      };
      const out: CmDiagnostic[] = diags.map((d) => {
        const r = spanToRange(d.span, lineFn, doc.lines);
        const cm: CmDiagnostic = { from: r.from, to: r.to, severity: d.severity, message: `${d.code} ${d.message}${d.hint ? `\nhint: ${d.hint}` : ""}`, source: d.code, renderMessage: renderDiag(d) };
        // a fix the compiler gives (E420 `==` → `=`): replace the span's text
        const fix = d.fix;
        if (fix && d.span.endLine === d.span.line) {
          cm.actions = [{ name: fix.label, apply: (v) => v.dispatch({ changes: { from: r.from, to: r.to, insert: fix.text } }) }];
        }
        // ladder quick fix (Phase 5d): line the branch up, OR written as rows
        if (d.code === "E802" || d.code === "E803") {
          cm.actions = [
            {
              name: "Line up",
              apply: (v) => {
                const fix = lineUpFix(v.state, d.span.line);
                if (fix) v.dispatch(fix);
              },
            },
          ];
        }
        return cm;
      });
      view.dispatch(setDiagnostics(view.state, out));
    },
    goTo(line, col = 1, focus = true) {
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      const pos = l.from + Math.min(Math.max(0, col - 1), l.length);
      view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      if (focus) view.focus();
    },
    changeLines(lines) {
      const changes: Array<{ from: number; to: number; insert: string }> = [];
      lines.forEach((text, i) => {
        const l = view.state.doc.line(i + 1);
        if (l.text === text) return;
        const max = Math.min(text.length, l.length);
        let a = 0;
        while (a < max && text[a] === l.text[a]) a++;
        let b = 0;
        while (b < max - a && text[text.length - 1 - b] === l.text[l.length - 1 - b]) b++;
        changes.push({ from: l.from + a, to: l.to - b, insert: text.slice(a, text.length - b) });
      });
      if (changes.length) view.dispatch({ changes, userEvent: "rename" });
    },
    select(line, col, endCol, focus = false) {
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      const from = l.from + Math.min(Math.max(0, col - 1), l.length);
      const to = l.from + Math.min(Math.max(0, endCol - 1), l.length);
      view.dispatch({ selection: EditorSelection.range(from, Math.max(from, to)), effects: EditorView.scrollIntoView(from, { y: "center" }) });
      if (focus) view.focus();
    },
    insertSnippet(template, line) {
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      const from = l.from + /^[ \t]*/.exec(l.text)![0].length;
      view.focus();
      snippet(template)(view, null, from, l.to);
    },
    lines: () => view.state.doc.toJSON(),
    focus: () => view.focus(),
    setStepNames(names) {
      const next = new Set([...names].map((n) => n.toLowerCase()));
      if (next.size === stepNames.size && [...next].every((n) => stepNames.has(n))) return;
      stepNames = next;
      view.dispatch({ effects: setStepNames.of(next) });
    },
    setSimLines(steps, actions) {
      view.dispatch({ effects: setSimLines.of({ steps, actions }) });
    },
    setSimView(v) {
      view.dispatch({ effects: setSimView.of(v) });
    },
    setStructureColumn(on) {
      if (on === stOn) return;
      stOn = on;
      view.dispatch({ effects: stColumn.reconfigure(on ? structureColumn : []) });
    },
  };

  return editor;
}
