/**
 * Add-On Instructions read from an L5X (Phase 6b): the `<AddOnInstructionDefinitions>` of the
 * export's context become `aoi … end` blocks (parameters, local tags, routines), and an instance
 * tag's Decorated data its value lines, those that differ from the instruction's defaults.
 * As Studio writes them: testpack/tp17_aoi_gemma.L5X, tp19_udt_machine.L5X.
 */
import { type AoiDecl, type AoiParam, key, type TagType } from "../model/ast.js";
import { CARRIED_TYPES, decodeRadix, readStringLiteral, SCALAR_TYPES, stringLiteral } from "../model/types.js";
import { formatDuration } from "../render/ascii.js";
import { attr, type ScanElement } from "../tidy/scan.js";
import { quote, rllRungs, rungLines, stLines } from "./routines.js";
import { leavesOf, type ImportedTypes } from "./structs.js";
import { aoiType } from "../model/structs.js";

const SCALARS = new Set(SCALAR_TYPES);
const at0 = { line: 1, col: 1 };

type AoiRoutine = { kind: "ladder"; name: string; rungs: Array<{ text: string; comment?: string }> } | { kind: "st"; name: string; lines: string[] };

export interface ImportedAoi {
  decl: AoiDecl;
  routines: AoiRoutine[];
  /** Each parameter's and local tag's default, as written in the L5X (by key). */
  defaults: Map<string, string>;
}

const descriptionOf = (el: ScanElement): string | undefined => {
  const d = el.children.find((c) => c.name === "Description");
  const text = d?.text.replace(/\r\n/g, "\n").replace(/^\s*\n|\n\s*$/g, "").trim();
  return text || undefined;
};

/** A default as Decorated data gives it: a value, a TIMER's PRE, a STRING's DATA. */
function defaultOf(el: ScanElement): string | undefined {
  // Studio v35 writes a STRING's (or a string type's) default as `<DefaultData Format="String">'.'`
  const text = el.children.find((c) => c.name === "DefaultData" && attr(c, "Format") === "String");
  if (text) return text.text.trim();
  const d = el.children.find((c) => c.name === "DefaultData" && attr(c, "Format") === "Decorated")?.children[0];
  if (!d) return undefined;
  if (d.name === "DataValue") return decodeRadix(attr(d, "Value") ?? "0", attr(d, "DataType"));
  const out: Array<[string, string]> = [];
  leavesOf(d, "", out);
  return out.length === 1 && out[0]![0] === "" ? out[0]![1] : undefined;
}

/**
 * Reads `<AddOnInstructionDefinitions>`. An instruction is kept when its parameters are of types
 * qSFC has, it has no alias parameter, and its routines are ladder or ST; else it is left out,
 * with the reason (its instances' types are then inferred, as before).
 */
export function readAois(defs: ScanElement | undefined, types: ImportedTypes): { aois: ImportedAoi[]; skipped: Map<string, string>; notes: string[] } {
  const els = defs?.children.filter((c) => c.name === "AddOnInstructionDefinition") ?? [];
  const skipped = new Map<string, string>();
  const notes: string[] = [];
  const kept = new Map<string, ImportedAoi>();
  const names = new Set(els.map((e) => key(attr(e, "Name") ?? "")));
  // an instruction may use another as a local tag: read them until nothing changes
  const pending = [...els];
  for (let changed = true; changed && pending.length; ) {
    changed = false;
    for (const e of [...pending]) {
      const name = attr(e, "Name") ?? "";
      const r = readAoi(e, types, kept, names, skipped);
      if (r === "wait") continue;
      pending.splice(pending.indexOf(e), 1);
      changed = true;
      if (typeof r === "string") skipped.set(key(name), r);
      else {
        kept.set(key(name), r);
        const runs = ["ExecutePrescan", "ExecutePostscan", "ExecuteEnableInFalse"].filter((a) => attr(e, a) === "true");
        if (runs.length) notes.push(`Add-On Instruction ${name}: ${runs.join(", ")} not kept (qSFC exports it false); its other routines are kept as routines of the block`);
      }
    }
  }
  for (const e of pending) {
    const name = attr(e, "Name") ?? "";
    skipped.set(key(name), `${name} uses an instruction or a type that is left out`);
  }
  return { aois: [...kept.values()], skipped, notes };
}

function readAoi(
  e: ScanElement,
  types: ImportedTypes,
  kept: ReadonlyMap<string, ImportedAoi>,
  names: ReadonlySet<string>,
  skipped: ReadonlyMap<string, string>,
): ImportedAoi | string | "wait" {
  const name = attr(e, "Name") ?? "";
  const decl: AoiDecl = { name: { text: name, span: at0 }, revision: (attr(e, "Revision") ?? "1.0").trim(), params: [], routines: [], span: at0 };
  if (!/^\d+\.\d+$/.test(decl.revision)) decl.revision = "1.0";
  const d = descriptionOf(e);
  if (d) decl.description = d;
  const defaults = new Map<string, string>();
  const params = e.children.find((c) => c.name === "Parameters")?.children.filter((c) => c.name === "Parameter") ?? [];
  const locals = e.children.find((c) => c.name === "LocalTags")?.children.filter((c) => c.name === "LocalTag") ?? [];
  for (const [el, isLocal] of [...params.map((p) => [p, false] as const), ...locals.map((p) => [p, true] as const)]) {
    const pname = attr(el, "Name") ?? "";
    if (["enablein", "enableout"].includes(key(pname))) continue;
    const dt = attr(el, "DataType") ?? "";
    const usage = isLocal ? "local" : ({ Input: "in", Output: "out", InOut: "inout" } as const)[attr(el, "Usage") ?? ""];
    if (!usage) return `${name}: the parameter ${pname} has no usage qSFC knows`;
    if (attr(el, "TagType") === "Alias") {
      // its type is its target's, found once every parameter and local tag is read
      const p: AoiParam = { name: { text: pname, span: at0 }, usage, span: at0, alias: (attr(el, "AliasFor") ?? "").replace(/\s+/g, "") };
      if (attr(el, "Required") === "true") p.required = true;
      const pd = descriptionOf(el);
      if (pd) p.description = pd;
      decl.params.push(p);
      continue;
    }
    const p: AoiParam = { name: { text: pname, span: at0 }, usage, span: at0 };
    if (usage === "inout" || (!isLocal && attr(el, "Required") === "true")) p.required = true;
    if (SCALARS.has(dt.toUpperCase()) || CARRIED_TYPES.includes(dt.toUpperCase())) p.type = dt.toUpperCase() as TagType;
    else if (types.table.has(key(dt)) && !types.table.get(key(dt))!.aoi) {
      p.type = types.table.get(key(dt))!.stringLen !== undefined ? "STRING" : "STRUCT";
      p.udt = types.table.get(key(dt))!.name.text;
    } else if (kept.has(key(dt))) {
      p.type = "STRUCT";
      p.udt = kept.get(key(dt))!.decl.name.text;
    } else if (names.has(key(dt)) && !skipped.has(key(dt))) {
      return "wait"; // another instruction of the file, not read yet
    } else {
      return `${name}: ${pname} is of type ${dt}, which qSFC doesn't have yet${types.skipped.has(key(dt)) || skipped.has(key(dt)) ? " (left out)" : ""}`;
    }
    const dims = Number(attr(el, "Dimensions") ?? "0");
    if (dims > 0) p.dims = dims;
    const pd = descriptionOf(el);
    if (pd) p.description = pd;
    const def = defaultOf(el);
    if (def !== undefined) {
      defaults.set(key(pname), def);
      setInitial(p, def);
    }
    decl.params.push(p);
  }
  for (const p of decl.params) {
    if (p.alias === undefined) continue;
    const t = aliasType(p.alias, decl.params, types, kept);
    if (!t) return `${name}: the alias parameter ${p.name.text} stands for ${p.alias}, which qSFC can't follow`;
    p.type = t;
  }
  const routines: AoiRoutine[] = [];
  for (const r of e.children.find((c) => c.name === "Routines")?.children.filter((c) => c.name === "Routine") ?? []) {
    const rname = attr(r, "Name") ?? "";
    const type = attr(r, "Type");
    if (type === "RLL") routines.push({ kind: "ladder", name: rname, rungs: rllRungs(r.children.find((c) => c.name === "RLLContent")) });
    else if (type === "ST") routines.push({ kind: "st", name: rname, lines: stLines(r.children.find((c) => c.name === "STContent")) });
    else return `${name}: its routine ${rname} is ${type}; qSFC has ladder and ST`;
  }
  if (!routines.some((r) => key(r.name) === "logic")) return `${name} has no Logic routine`;
  return { decl, routines, defaults };
}

/**
 * The type an alias parameter takes from what it stands for: `Inputs.9` a bit (BOOL),
 * `Values[2]` an element, `Name.LEN` a string's length (DINT), `Cfg.Speed` a member.
 */
function aliasType(path: string, params: readonly AoiParam[], types: ImportedTypes, aois: ReadonlyMap<string, ImportedAoi>): TagType | undefined {
  const parts = path.match(/\[\d+\]|\.?\w+/g) ?? [];
  const base = params.find((p) => p.alias === undefined && key(p.name.text) === key(parts[0] ?? ""));
  if (!base?.type) return undefined;
  let cur: { type: TagType; udt?: string; dims?: number } = { type: base.type, ...(base.udt !== undefined ? { udt: base.udt } : {}), ...(base.dims !== undefined ? { dims: base.dims } : {}) };
  for (const part of parts.slice(1)) {
    if (part.startsWith("[")) {
      if (cur.dims === undefined) return undefined;
      cur = { type: cur.type, ...(cur.udt !== undefined ? { udt: cur.udt } : {}) };
      continue;
    }
    const m = part.slice(1);
    if (cur.dims !== undefined) return undefined;
    if (/^\d+$/.test(m)) {
      if (!["SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT"].includes(cur.type)) return undefined;
      cur = { type: "BOOL" };
    } else if (cur.type === "STRING") {
      if (key(m) === "len") cur = { type: "DINT" };
      else if (key(m) === "data") cur = { type: "SINT", dims: 82 };
      else return undefined;
    } else if (cur.type === "TIMER" || cur.type === "COUNTER") {
      cur = { type: ["pre", "acc"].includes(key(m)) ? "DINT" : "BOOL" };
    } else if (cur.type === "STRUCT" && cur.udt !== undefined) {
      // a member of a structure, or of an Add-On Instruction's instance (`LINT.MAX`)
      const owner = types.table.get(key(cur.udt)) ?? (aois.has(key(cur.udt)) ? aoiType(aois.get(key(cur.udt))!.decl) : undefined);
      const mem = owner?.members.find((x) => key(x.name.text) === key(m));
      if (!mem?.type) return undefined;
      cur = { type: mem.type, ...(mem.udt !== undefined ? { udt: mem.udt } : {}), ...(mem.dims !== undefined ? { dims: mem.dims } : {}) };
    } else return undefined;
  }
  return cur.dims === undefined && cur.type !== "STRUCT" ? cur.type : undefined;
}

function setInitial(p: AoiParam, raw: string): void {
  if (p.dims !== undefined || p.type === "STRUCT" || p.type === undefined) return;
  if (p.type === "STRING") {
    const v = raw.startsWith("'") ? readStringLiteral(raw, 0).value : "";
    if (v) p.initialText = v;
    return;
  }
  const n = Number(raw);
  if (Number.isFinite(n) && n !== 0) p.initial = p.type === "BOOL" ? 1 : n;
}

/** A parameter's or local tag's default as written on its line (`= 1`, `= 2s`, `= 'A'`). */
function valueText(p: AoiParam, raw?: string): string {
  if (p.initialText !== undefined) return ` = ${stringLiteral(p.initialText)}`;
  if (p.initial === undefined) return "";
  // an integer as the L5X writes it: a 64-bit limit keeps its digits
  if (raw !== undefined && /^-?\d+$/.test(raw) && p.type !== "BOOL" && p.type !== "TIMER") return ` = ${raw}`;
  return ` = ${p.type === "TIMER" && Number.isInteger(p.initial) && p.initial > 0 ? formatDuration(p.initial) : p.initial}`;
}

/** The `aoi` blocks of the given instructions. */
export function aoiBlocks(aois: readonly ImportedAoi[]): string[] {
  return aois.flatMap(({ decl, routines, defaults }) => {
    const typeText = (p: AoiParam): string => {
      const base = p.udt ?? p.type!;
      return p.dims !== undefined ? `ARRAY[0..${p.dims - 1}] OF ${base}` : base;
    };
    const lefts = decl.params.map((p) => `${p.usage} ${p.name.text}`);
    const w = Math.max(0, ...lefts.map((l) => l.length));
    const rights = decl.params.map((p) => `${typeText(p)}${p.required && p.usage !== "inout" ? " required" : ""}${p.alias !== undefined ? ` alias ${p.alias}` : valueText(p, defaults.get(key(p.name.text)))}`);
    const tw = Math.max(0, ...rights.map((r) => r.length));
    const isRoutine = (n: string): boolean => routines.some((r) => key(r.name) === key(n));
    const preset = (tag: string): number => decl.params.find((p) => key(p.name.text) === key(tag))?.initial ?? 0;
    return [
      `aoi ${decl.name.text} rev ${decl.revision}${decl.description ? ` ${quote(decl.description)}` : ""}`,
      ...decl.params.map((p, i) => `  ${lefts[i]!.padEnd(w)} : ${p.description ? `${rights[i]!.padEnd(tw)}  ${quote(p.description)}` : rights[i]}`),
      ...routines.flatMap((r) =>
        r.kind === "ladder"
          ? [`  ladder ${r.name}`, ...r.rungs.flatMap((g) => rungLines(g.text, g.comment, isRoutine, preset).map((l) => `  ${l}`))]
          : [`  st ${r.name}`, ...r.lines.map((l) => (l.trim() ? `    ${l}` : ""))],
      ),
      "end",
      "",
    ];
  });
}

/**
 * The value lines of an instance (or an array of them): its values that differ from the
 * instruction's defaults. EnableOut is the instruction's own output: not written.
 */
export function aoiValueLines(aoi: ImportedAoi, decorated: ScanElement | undefined): string[] {
  if (!decorated) return [];
  const leaves: Array<[string, string]> = [];
  if (decorated.name === "Array") leavesOf({ ...decorated, children: [decorated] } as ScanElement, "", leaves);
  else leavesOf(decorated, "", leaves);
  const out: string[] = [];
  for (const [path, raw] of leaves) {
    const member = /(\w+)$/.exec(path)?.[1] ?? "";
    if (key(member) === "enableout") continue;
    const p = aoi.decl.params.find((x) => key(x.name.text) === key(member));
    if (key(member) !== "enablein" && (!p || p.alias !== undefined)) continue;
    const def = key(member) === "enablein" ? "1" : (aoi.defaults.get(key(member)) ?? "0");
    if (p?.type === "STRING") {
      const v = raw.startsWith("'") ? readStringLiteral(raw, 0).value : "";
      const dv = def.startsWith("'") ? readStringLiteral(def, 0).value : "";
      if (v !== dv) out.push(`  ${path} = ${stringLiteral(v)}`);
      continue;
    }
    if (Number(raw) === Number(def) || !Number.isFinite(Number(raw))) continue;
    const v = p?.type === "BOOL" || !p ? (Number(raw) ? "1" : "0") : p.type === "TIMER" && Number.isInteger(Number(raw)) && Number(raw) > 0 ? formatDuration(Number(raw)) : raw;
    out.push(`  ${path} = ${v}`);
  }
  return out;
}
