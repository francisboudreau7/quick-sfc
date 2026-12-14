/**
 * User-defined structures (Phase 6a-4): what a type holds, what a member path (`speed`,
 * `steps[1]`, `[0].name`, `cfg.speed`) names, and every leaf of a tag (a scalar, a STRING, a
 * TIMER or a COUNTER). One logic for the parser, the tag analysis, the export, the import and
 * the simulation. Pure.
 */
import { key, type AoiDecl, type TagType, type TypeDecl, type TypeMember } from "./ast.js";

/** What a tag, a member or an element holds. */
export interface Shape {
  type: TagType;
  /** A structure's type name (type STRUCT). */
  udt?: string;
  /** An array: its number of elements. */
  dims?: number;
}

export type TypeTable = ReadonlyMap<string, TypeDecl>;

/**
 * An Add-On Instruction's public face as a structure type (Phase 6b): EnableIn, EnableOut, then
 * its Input and Output parameters, in order. Its local tags stay inside, and an InOut parameter
 * is a reference given at each call, not data of the instance (as in Logix).
 */
export function aoiType(aoi: AoiDecl): TypeDecl {
  const sys = (name: string): TypeMember => ({ name: { text: name, span: aoi.name.span }, type: "BOOL", span: aoi.span });
  return {
    name: aoi.name,
    ...(aoi.description !== undefined ? { description: aoi.description } : {}),
    members: [sys("EnableIn"), sys("EnableOut"), ...aoi.params.filter((p) => p.usage === "in" || p.usage === "out")],
    span: aoi.span,
    aoi,
  };
}

/**
 * The structures of Logix's ST timers, counter and one-shots (Phase 6c, Studio 5000's help, read
 * 2026-12-14): TONR / TOFR / RTOR take an FBD_TIMER, CTUD an FBD_COUNTER, OSRI / OSFI an
 * FBD_ONESHOT. Members in Studio's order (FBD_TIMER as LogixLibraries' exports show it; the
 * other two in the help's order **[Verify]**); an alias member is a bit of Status.
 */
const FBD: Record<string, Array<[string, TagType, string?]>> = {
  FBD_TIMER: [
    ["EnableIn", "BOOL"], ["TimerEnable", "BOOL"], ["PRE", "DINT"], ["Reset", "BOOL"], ["EnableOut", "BOOL"], ["ACC", "DINT"],
    ["EN", "BOOL"], ["TT", "BOOL"], ["DN", "BOOL"], ["Status", "DINT"], ["InstructFault", "BOOL", "Status.0"], ["PresetInv", "BOOL", "Status.1"],
  ],
  FBD_COUNTER: [
    ["EnableIn", "BOOL"], ["CUEnable", "BOOL"], ["CDEnable", "BOOL"], ["PRE", "DINT"], ["Reset", "BOOL"], ["EnableOut", "BOOL"],
    ["ACC", "DINT"], ["CU", "BOOL"], ["CD", "BOOL"], ["DN", "BOOL"], ["OV", "BOOL"], ["UN", "BOOL"],
  ],
  FBD_ONESHOT: [["EnableIn", "BOOL"], ["InputBit", "BOOL"], ["EnableOut", "BOOL"], ["OutputBit", "BOOL"]],
};
const NOWHERE = { line: 0, col: 0 };
export const FBD_TYPES: readonly TypeDecl[] = Object.entries(FBD).map(([name, members]) => ({
  name: { text: name, span: NOWHERE },
  members: members.map(([n, type, alias]) => ({ name: { text: n, span: NOWHERE }, type, ...(alias ? { alias } : {}), span: NOWHERE })),
  span: NOWHERE,
  builtin: true,
}));
/** An FBD structure's name in upper case (`FBD_TIMER`), or undefined. */
export const fbdType = (udt: string | undefined): string | undefined => (udt !== undefined && FBD[udt.toUpperCase()] ? udt.toUpperCase() : undefined);

/** A file's types for instances and members: its `type` blocks, its Add-On Instructions, Logix's FBD structures. */
export const programTypes = (program: { types?: readonly TypeDecl[]; aois?: readonly AoiDecl[] }): TypeDecl[] => [
  ...(program.types ?? []),
  ...(program.aois ?? []).map(aoiType),
  ...FBD_TYPES,
];

/** The file's types by name (case-insensitive). */
export function typeTable(types: readonly TypeDecl[] | undefined): Map<string, TypeDecl> {
  const t = new Map<string, TypeDecl>();
  for (const d of types ?? []) if (!t.has(key(d.name.text))) t.set(key(d.name.text), d);
  return t;
}

export const shapeOf = (m: TypeMember): Shape | undefined => {
  if (!m.type) return undefined;
  const s: Shape = { type: m.type };
  if (m.udt !== undefined) s.udt = m.udt;
  if (m.dims !== undefined) s.dims = m.dims;
  return s;
};

/** A structure type's member by name (case-insensitive). */
export function memberOf(table: TypeTable, udt: string, name: string): TypeMember | undefined {
  return table.get(key(udt))?.members.find((m) => key(m.name.text) === key(name));
}

/** The parts of a path: names and indexes. */
export function pathParts(path: string): Array<{ name: string } | { index: number }> | undefined {
  const out: Array<{ name: string } | { index: number }> = [];
  const re = /\.?([A-Za-z_]\w*)|\[\s*(\d+)\s*\]/y;
  let i = 0;
  while (i < path.length) {
    re.lastIndex = i;
    const m = re.exec(path);
    if (!m) return undefined;
    if (m[1] !== undefined) {
      if (out.length > 0 && path[i] !== ".") return undefined; // a name after the first needs its dot
      if (out.length === 0 && path[i] === ".") return undefined;
      out.push({ name: m[1] });
    } else out.push({ index: Number(m[2]) });
    i = re.lastIndex;
  }
  return out;
}

/** What `path` names inside `shape`, or why it names nothing. */
export function resolvePath(table: TypeTable, shape: Shape, path: string): { shape: Shape; error?: undefined } | { error: string; shape?: undefined } {
  const parts = pathParts(path);
  if (!parts || parts.length === 0) return { error: `\`${path}\` is not a member path: write \`speed\`, \`steps[1]\` or \`[0].name\`` };
  let cur: Shape = shape;
  let seen = "";
  for (const p of parts) {
    if ("index" in p) {
      if (cur.dims === undefined) return { error: `\`${seen || "it"}\` is not an array` };
      if (p.index >= cur.dims) return { error: `\`${seen}[${p.index}]\` is outside: its indexes go from 0 to ${cur.dims - 1}` };
      seen += `[${p.index}]`;
      cur = cur.udt !== undefined ? { type: cur.type, udt: cur.udt } : { type: cur.type };
      continue;
    }
    if (cur.dims !== undefined) return { error: `\`${seen}\` is an array: give an index first, \`${seen}[0]\`` };
    if (cur.type === "STRING" && (key(p.name) === "len" || key(p.name) === "data")) {
      // a STRING's length, or its characters (SINTs)
      seen += `.${p.name}`;
      cur = key(p.name) === "len" ? { type: "DINT" } : { type: "SINT", dims: stringLength(table, cur.udt) };
      continue;
    }
    if (cur.type !== "STRUCT" || cur.udt === undefined) return { error: `\`${seen || p.name}\` is not a structure: it has no member \`${p.name}\`` };
    const m = memberOf(table, cur.udt, p.name);
    if (!m) return { error: `\`${cur.udt}\` has no member \`${p.name}\`` };
    const s = shapeOf(m);
    if (!s) return { error: `the member \`${p.name}\` of \`${cur.udt}\` has no valid type` };
    seen += seen ? `.${m.name.text}` : m.name.text;
    cur = s;
  }
  return { shape: cur };
}

/** A leaf holds a value: not a structure, not an array. */
const isLeaf = (s: Shape): boolean => s.dims === undefined && s.type !== "STRUCT";

/**
 * Every leaf of `shape`, with its path from the tag (`speed`, `steps[0]`, `[1].name`), in
 * member order. Structures nest; types used inside themselves stop the walk (`seen`).
 */
export function leaves(table: TypeTable, shape: Shape, prefix = "", seen: ReadonlySet<string> = new Set()): Array<{ path: string; type: TagType; owner?: TypeDecl }> {
  if (isLeaf(shape)) return [{ path: prefix, type: shape.type }];
  if (shape.dims !== undefined) {
    const el: Shape = shape.udt !== undefined ? { type: shape.type, udt: shape.udt } : { type: shape.type };
    return [...Array(shape.dims).keys()].flatMap((i) => leaves(table, el, `${prefix}[${i}]`, seen));
  }
  const t = shape.udt !== undefined ? table.get(key(shape.udt)) : undefined;
  if (!t || seen.has(key(t.name.text))) return [];
  const inner = new Set(seen).add(key(t.name.text));
  // an alias member holds no data of its own: not a leaf
  return t.members.filter((m) => m.alias === undefined).flatMap((m) => {
    const s = shapeOf(m);
    if (!s) return [];
    const path = prefix ? `${prefix}.${m.name.text}` : m.name.text;
    // a member's own value: which type holds it (an FBD structure's EnableIn starts at 1)
    return isLeaf(s) ? [{ path, type: s.type, owner: t }] : leaves(table, s, path, inner);
  });
}

/** A string type's length (`type STR_40 : STRING[40]`), else a STRING's 82. */
export const stringLength = (table: TypeTable, udt: string | undefined): number =>
  (udt !== undefined ? table.get(key(udt))?.stringLen : undefined) ?? 82;

/** Types `udt` uses, directly or not (to find a type used inside itself, and the export's order). */
export function usedTypes(table: TypeTable, udt: string, out = new Set<string>()): Set<string> {
  for (const m of table.get(key(udt))?.members ?? []) {
    if ((m.type === "STRUCT" || m.type === "STRING") && m.udt !== undefined && !out.has(key(m.udt))) {
      out.add(key(m.udt));
      usedTypes(table, m.udt, out);
    }
  }
  return out;
}
