/**
 * The ladder editing aids in CodeMirror (Phase 5d, PLAN 5d 1–10): auto-close, live alignment,
 * Enter / Tab in branches, commands, rung numbers and shading, branch guides and matching bars,
 * paste from Studio, hover with the Studio text. The logic is in app/ladder-edit.ts.
 */
import { EditorState, Prec, RangeSetBuilder, StateField, type Extension, type Text, type TransactionSpec } from "@codemirror/state";
import { closeHoverTooltips, Decoration, EditorView, hoverTooltip, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import {
  alignRung,
  barRun,
  emptyRow,
  guides,
  ladderMask,
  nextPart,
  nextRow,
  rungAt,
  rungInBars,
  rungInLogic,
  rungsOf,
  rungStudioText,
  studioPaste,
  toggleContact,
  wrapInBranch,
} from "./ladder-edit.js";

const linesOf = (doc: Text): string[] => doc.toJSON();

/** The ladder lines and rungs of the document, kept up to date. */
export const ladderInfo = StateField.define<{ mask: boolean[]; rungs: Array<{ from: number; to: number; top: number; n: number }> }>({
  create: (s) => {
    const lines = linesOf(s.doc);
    return { mask: ladderMask(lines), rungs: rungsOf(lines) };
  },
  update: (v, tr) => {
    if (!tr.docChanged) return v;
    const lines = linesOf(tr.newDoc);
    return { mask: ladderMask(lines), rungs: rungsOf(lines) };
  },
});

/** The rung number to show in the S/T column for (1-based) line n, if it is a ladder line. */
export function rungMark(state: EditorState, n: number): string | undefined {
  const info = state.field(ladderInfo, false);
  if (!info || !info.mask[n - 1]) return undefined;
  const r = info.rungs.find((g) => g.from === n - 1);
  if (r) return String(r.n);
  return info.rungs.some((g) => n - 1 > g.from && n - 1 <= g.to) ? "┆" : "";
}

function inLadder(state: EditorState, pos: number): boolean {
  const info = state.field(ladderInfo, false);
  return !!info?.mask[state.doc.lineAt(pos).number - 1];
}

function rungOf(state: EditorState, pos: number): { from: number; to: number; top: number } | undefined {
  const lines = linesOf(state.doc);
  return rungAt(lines, state.doc.lineAt(pos).number - 1);
}

/** Replace lines from..to (0-based) with `text` lines. */
function replaceLines(doc: Text, from: number, to: number, text: readonly string[]): { from: number; to: number; insert: string } {
  return { from: doc.line(from + 1).from, to: doc.line(to + 1).to, insert: text.join("\n") };
}

// ---- 1. auto-close and step over -------------------------------------------------------------

const PAIRS: Record<string, [string, number]> = { "(": ["(  )", 2], "[": ["[]", 1], "|": ["|  |", 2] };

const autoClose = EditorView.inputHandler.of((view, from, to, text) => {
  if (!inLadder(view.state, from) || view.state.selection.ranges.length > 1) return false;
  const next = view.state.doc.sliceString(to, to + 1);
  // typing the closer right before it steps over
  if ((text === ")" || text === "]" || text === "|") && next === text && from === to) {
    view.dispatch({ selection: { anchor: to + 1 }, userEvent: "input" });
    return true;
  }
  const pair = PAIRS[text];
  if (!pair) return false;
  const line = view.state.doc.lineAt(from);
  const after = line.text.slice(to - line.from);
  // only before the end of the line or a space: not in the middle of a word
  if (after !== "" && !/^\s/.test(after)) return false;
  // `|` closes only when this row is not already a branch row (Enter makes the next rows)
  view.dispatch({ changes: { from, to, insert: pair[0] }, selection: { anchor: from + pair[1] }, userEvent: "input" });
  return true;
});

// ---- 2. live alignment ------------------------------------------------------------------------

const liveAlign = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  // pasted or dropped text is kept as it is (Studio text has its own paste handler)
  if (tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop")) return tr;
  const doc = tr.newDoc;
  const lines = linesOf(doc);
  const mask = ladderMask(lines);
  const touched = new Set<number>();
  tr.changes.iterChangedRanges((_a, _b, fromB, toB) => {
    for (let n = doc.lineAt(fromB).number; n <= doc.lineAt(toB).number; n++) touched.add(n - 1);
  });
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const done = new Set<number>();
  for (const i of touched) {
    if (!mask[i]) continue;
    const r = rungAt(lines, i, mask);
    if (!r || done.has(r.from) || r.from === r.to) continue;
    done.add(r.from);
    const before = lines.slice(r.from, r.to + 1);
    const after = alignRung(before);
    after.forEach((l, k) => {
      const old = before[k]!;
      if (l === old) return;
      // the smallest change (spaces before a bar), so the cursor stays where it is
      let a = 0;
      while (a < l.length && a < old.length && l[a] === old[a]) a++;
      let b = 0;
      while (b < l.length - a && b < old.length - a && l[l.length - 1 - b] === old[old.length - 1 - b]) b++;
      const line = doc.line(r.from + k + 1);
      changes.push({ from: line.from + a, to: line.from + old.length - b, insert: l.slice(a, l.length - b) });
    });
  }
  if (!changes.length) return tr;
  return [tr, { changes, sequential: true } as TransactionSpec];
});

// ---- 3–5. keys ---------------------------------------------------------------------------------

function enter(view: EditorView): boolean {
  const s = view.state;
  const sel = s.selection.main;
  if (!sel.empty || !inLadder(s, sel.head)) return false;
  const line = s.doc.lineAt(sel.head);
  if (emptyRow(line.text) && rungOf(s, sel.head)) {
    // an empty row: leave the branch (the row goes, a blank line ends the rung)
    view.dispatch({ changes: { from: line.from, to: line.to, insert: "" }, selection: { anchor: line.from }, userEvent: "input" });
    return true;
  }
  const row = nextRow(line.text, sel.head - line.from);
  if (!row || !rungOf(s, sel.head)) return false;
  // the new row goes under the current line, after any line of a branch nested in it
  view.dispatch({
    changes: { from: line.to, insert: `\n${row.text}` },
    selection: { anchor: line.to + 1 + row.cursor },
    userEvent: "input",
  });
  return true;
}

function tab(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const s = view.state;
    const sel = s.selection.main;
    if (!inLadder(s, sel.head)) return false;
    const r = rungOf(s, sel.head);
    if (!r) return false;
    const line = s.doc.lineAt(sel.head);
    const lines = linesOf(s.doc);
    const p = nextPart(lines, line.number - 1, sel.head - line.from, dir, r.from, r.to);
    if (!p) return true; // stay in the rung
    view.dispatch({ selection: { anchor: s.doc.line(p.line + 1).from + p.col }, scrollIntoView: true });
    return true;
  };
}

function wrap(view: EditorView): boolean {
  const s = view.state;
  const sel = s.selection.main;
  if (sel.empty || !inLadder(s, sel.from)) return false;
  const line = s.doc.lineAt(sel.from);
  if (s.doc.lineAt(sel.to).number !== line.number) return false;
  const w = wrapInBranch(line.text, sel.from - line.from, sel.to - line.from);
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: `${w.first}\n${w.second}` },
    selection: { anchor: line.from + w.first.length + 1 + (sel.from - line.from) + 2 },
    userEvent: "input",
  });
  return true;
}

function addRung(view: EditorView): boolean {
  const s = view.state;
  const head = s.selection.main.head;
  if (!inLadder(s, head)) return false;
  const r = rungOf(s, head);
  const last = s.doc.line((r?.to ?? s.doc.lineAt(head).number - 1) + 1);
  view.dispatch({ changes: { from: last.to, insert: "\nrung " }, selection: { anchor: last.to + 6 }, scrollIntoView: true, userEvent: "input" });
  return true;
}

function moveRung(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const s = view.state;
    const head = s.selection.main.head;
    if (!inLadder(s, head)) return false;
    const r = rungOf(s, head);
    if (!r) return false;
    const info = s.field(ladderInfo);
    const i = info.rungs.findIndex((g) => g.from === r.from);
    const other = info.rungs[i + dir];
    // only within the routine, and next to it (no blank line between); a rung moves with its comment
    if (!other || (dir === 1 ? other.top !== r.to + 1 : other.to !== r.top - 1)) return true;
    const lines = linesOf(s.doc);
    const a = dir === 1 ? r : other;
    const b = dir === 1 ? other : r;
    const swapped = [...lines.slice(b.top, b.to + 1), ...lines.slice(a.top, a.to + 1)];
    const line = s.doc.lineAt(head);
    const offset = head - line.from;
    const newLine = dir === 1 ? line.number - 1 + (b.to - b.top + 1) : line.number - 1 - (other.to - other.top + 1);
    const change = replaceLines(s.doc, a.top, b.to, swapped);
    const doc = s.update({ changes: change }).state.doc;
    view.dispatch({ changes: change, selection: { anchor: doc.line(newLine + 1).from + offset }, scrollIntoView: true, userEvent: "move.line" });
    return true;
  };
}

function toggle(view: EditorView): boolean {
  const s = view.state;
  const head = s.selection.main.head;
  if (!inLadder(s, head)) return false;
  const line = s.doc.lineAt(head);
  const t = toggleContact(line.text, head - line.from);
  if (!t) return true;
  view.dispatch({ changes: { from: line.from, to: line.to, insert: t.text }, selection: { anchor: line.from + t.col }, userEvent: "input" });
  return true;
}

const keys = Prec.high(
  keymap.of([
    { key: "Enter", run: enter },
    { key: "Tab", run: tab(1) },
    { key: "Shift-Tab", run: tab(-1) },
    { key: "Mod-b", run: wrap },
    { key: "Mod-Enter", run: addRung },
    { key: "Alt-ArrowUp", run: moveRung(-1) },
    { key: "Alt-ArrowDown", run: moveRung(1) },
    { key: "Mod-i", run: toggle },
  ]),
);

// ---- 6. rung shading, branch guides, matching bars ----------------------------------------------

const bandEven = Decoration.line({ class: "cm-rung-even" });
const bandOdd = Decoration.line({ class: "cm-rung-odd" });
const guideMark = Decoration.mark({ class: "cm-branch-guide" });
const matchMark = Decoration.mark({ class: "cm-bar-match" });

function visuals(view: EditorView): DecorationSet {
  const s = view.state;
  const info = s.field(ladderInfo);
  if (!info.rungs.length) return Decoration.none;
  const lines = linesOf(s.doc);
  const marks: Array<{ from: number; to: number; deco: Decoration }> = [];
  const head = s.selection.main.head;
  const curLine = s.doc.lineAt(head);
  for (const r of info.rungs) {
    for (let i = r.top; i <= r.to; i++) {
      const l = s.doc.line(i + 1);
      marks.push({ from: l.from, to: l.from, deco: r.n % 2 ? bandOdd : bandEven });
    }
    for (const g of guides(lines, r.from, r.to)) {
      const p = s.doc.line(g.line + 1).from + g.col;
      marks.push({ from: p, to: p + 1, deco: guideMark });
    }
    // matching bars: the column of the bar next to the cursor
    if (curLine.number - 1 >= r.from && curLine.number - 1 <= r.to) {
      const col = head - curLine.from;
      for (const c of [col, col - 1]) {
        const run = barRun(lines, curLine.number - 1, c, r.from, r.to);
        if (run.length < 2) continue;
        for (const k of run) {
          const p = s.doc.line(k + 1).from + c;
          marks.push({ from: p, to: p + 1, deco: matchMark });
        }
        break;
      }
    }
  }
  marks.sort((a, b) => a.from - b.from || (a.to - a.from) - (b.to - b.from));
  const b = new RangeSetBuilder<Decoration>();
  for (const m of marks) b.add(m.from, m.to, m.deco);
  return b.finish();
}

const visualPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = visuals(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet) this.decorations = visuals(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---- 9. paste from Studio -------------------------------------------------------------------------

const paste = EditorView.domEventHandlers({
  paste(e, view) {
    const text = e.clipboardData?.getData("text/plain");
    const head = view.state.selection.main.head;
    if (!text || !inLadder(view.state, head)) return false;
    const rungs = studioPaste(text);
    if (!rungs) return false;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.from);
    const atStart = line.text.slice(0, sel.from - line.from).trim() === "";
    const insert = (atStart ? "" : "\n") + rungs.join("\n");
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: "input.paste" });
    e.preventDefault();
    return true;
  },
});

// ---- 10. hover: the rung as Studio's text (and 8: rewrite it in bars) -----------------------------

const hover = hoverTooltip((view, pos) => {
  if (!inLadder(view.state, pos)) return null;
  const r = rungOf(view.state, pos);
  if (!r) return null;
  const lines = linesOf(view.state.doc).slice(r.from, r.to + 1);
  const text = rungStudioText(lines);
  if (!text) return null;
  const from = view.state.doc.line(r.from + 1).from;
  // the whole rung: the tooltip stays while the mouse is over the rung (or over the tooltip)
  const end = view.state.doc.line(r.to + 1).to;
  return {
    pos: from,
    end,
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-rung-tip";
      const head = document.createElement("div");
      head.className = "cm-rung-tip-h";
      head.textContent = "In Studio";
      const code = document.createElement("code");
      code.textContent = text;
      dom.append(head, code);
      const rewrite = (label: string, title: string, to: string[] | undefined): void => {
        if (!to || to.join("\n") === lines.join("\n")) return;
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.title = title;
        b.addEventListener("click", () => {
          // the tooltip closes: its buttons were made for the rung as it was
          view.dispatch({ changes: replaceLines(view.state.doc, r.from, r.to, to), effects: closeHoverTooltips, userEvent: "input" });
        });
        dom.append(b);
      };
      rewrite("Rewrite in bars", "Write this rung's branches as rows (OR becomes a branch), lined up", rungInBars(lines));
      // only when the conditions have a branch: otherwise logic would just add AND between contacts
      const logic = rungInLogic(lines);
      if (logic?.join("\n").includes(" OR ")) {
        rewrite("Rewrite in logic", "Write this rung's conditions with AND / OR (a branch of conditions becomes OR); branches of outputs stay as rows", logic);
      }
      return { dom };
    },
  };
}, { hoverTime: 450 });

/** Quick fix (8): the lined-up rung for a diagnostic on line `line` (1-based), if it changes it. */
export function lineUpFix(state: EditorState, line: number): TransactionSpec | undefined {
  const lines = linesOf(state.doc);
  const r = rungAt(lines, line - 1);
  if (!r) return undefined;
  const before = lines.slice(r.from, r.to + 1);
  const bars = rungInBars(before) ?? alignRung(before);
  if (bars.join("\n") === before.join("\n")) return undefined;
  return { changes: replaceLines(state.doc, r.from, r.to, bars) };
}

const theme = EditorView.baseTheme({
  ".cm-rung-even": { backgroundColor: "var(--rung-band, rgba(14,116,144,0.06))" },
  ".cm-branch-guide": { boxShadow: "inset 1.5px 0 0 var(--muted)" },
  ".cm-bar-match": { backgroundColor: "rgba(29,95,209,0.22)", borderRadius: "2px", fontWeight: "700" },
  ".cm-rung-tip": { padding: "6px 9px", maxWidth: "560px", fontSize: "12.5px" },
  ".cm-rung-tip-h": { fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.05em", opacity: "0.7", marginBottom: "3px" },
  ".cm-rung-tip code": { fontFamily: "var(--mono)", whiteSpace: "pre-wrap", wordBreak: "break-all" },
  ".cm-rung-tip button": { display: "block", marginTop: "6px", font: "inherit", fontSize: "12px", cursor: "pointer" },
});

/** Everything above, for createEditor. */
export function ladderEditing(): Extension {
  return [ladderInfo, keys, autoClose, liveAlign, visualPlugin, paste, hover, theme];
}

