/**
 * User-defined structures read from an L5X (Phase 6a-4): the `<DataTypes>` of the export's context
 * become `type … end` blocks, and the Decorated data of a tag of such a type becomes the value
 * lines under its `tag` line (`  speed = 1500`, `  [0].name = 'A'`), only those that aren't 0.
 * As Studio writes them (testpack/tp19_udt_machine.L5X): BOOL members are `BIT` members of a
 * hidden SINT (dropped here: the export packs them again), arrays have `Dimension`.
 */
import { key, type TagType, type TypeDecl, type TypeMember } from "../model/ast.js";
import { FBD_TYPES, fbdType, resolvePath, typeTable, type Shape, type TypeTable } from "../model/structs.js";
import { decodeRadix, readStringLiteral, SCALAR_TYPES, stringLiteral } from "../model/types.js";
import { formatDuration } from "../render/ascii.js";
import { attr, type ScanElement } from "../tidy/scan.js";

const SCALARS = new Set(SCALAR_TYPES);
const at0 = { line: 1, col: 1 };

/** The types of the context that qSFC can write, and why the others can't be. */
export interface ImportedTypes {
  table: TypeTable;
  decls: TypeDecl[];
  /** Types left out, with the reason (a custom string type, a member of a type qSFC doesn't have…). */
  skipped: Map<string, string>;
}

const descriptionOf = (el: ScanElement): string | undefined => {
  const d = el.children.find((c) => c.name === "Description");
  const text = d?.text.replace(/\r\n/g, "\n").replace(/^\s*\n|\n\s*$/g, "").trim();
  return text || undefined;
};

/** Reads `<DataTypes>`: a type is kept when all its members are of types qSFC has (or kept types). */
export function readDataTypes(dataTypes: ScanElement | undefined): ImportedTypes {
  const els = dataTypes?.children.filter((c) => c.name === "DataType") ?? [];
  const names = new Map(els.map((e) => [key(attr(e, "Name") ?? ""), attr(e, "Name") ?? ""]));
  const families = new Set(els.filter((e) => attr(e, "Family") === "StringFamily").map((e) => key(attr(e, "Name") ?? "")));
  const skipped = new Map<string, string>();
  const decls = new Map<string, TypeDecl>();
  for (const e of els) {
    const name = attr(e, "Name") ?? "";
    const decl: TypeDecl = { name: { text: name, span: at0 }, members: [], span: at0 };
    const d = descriptionOf(e);
    if (d) decl.description = d;
    const members = e.children.find((c) => c.name === "Members")?.children.filter((c) => c.name === "Member") ?? [];
    const hidden = new Set(members.filter((m) => attr(m, "Hidden") === "true").map((m) => attr(m, "Name") ?? ""));
    if (attr(e, "Family") === "StringFamily") {
      // a string type (`type STR_40 : STRING[40]`): its length is DATA's
      const len = Number(attr(members.find((m) => key(attr(m, "Name") ?? "") === "data") ?? e, "Dimension") ?? "0");
      if (len > 0) {
        decl.stringLen = len;
        decls.set(key(name), decl);
      } else skipped.set(key(name), `${name} is a string type without a DATA length`);
      continue;
    }
    if ((attr(e, "Family") ?? "NoFamily") !== "NoFamily") {
      skipped.set(key(name), `${name} is of the ${attr(e, "Family")} family, which qSFC doesn't have`);
      continue;
    }
    for (const m of members) {
      if (attr(m, "Hidden") === "true") continue; // the SINT holding BOOL members
      const mt = (attr(m, "DataType") ?? "").toUpperCase();
      const member: TypeMember = { name: { text: attr(m, "Name") ?? "", span: at0 }, span: at0 };
      const md = descriptionOf(m);
      if (md) member.description = md;
      if (mt === "BIT") {
        member.type = "BOOL";
        // a bit of a visible member (`Enabled` = `Status.0`): an alias; of a hidden SINT, a plain BOOL
        const target = attr(m, "Target");
        if (target !== undefined && !hidden.has(target)) member.alias = `${target}.${attr(m, "BitNumber") ?? "0"}`;
      }
      else if (SCALARS.has(mt)) member.type = mt as TagType;
      else if (fbdType(mt) && !names.has(key(mt))) {
        // Logix's own FBD_TIMER, FBD_COUNTER, FBD_ONESHOT (6c)
        member.type = "STRUCT";
        member.udt = fbdType(mt)!;
      } else if (names.has(key(mt))) {
        member.type = families.has(key(mt)) ? "STRING" : "STRUCT";
        member.udt = names.get(key(mt))!;
      } else {
        skipped.set(key(name), `${name} has a member of type ${attr(m, "DataType")}, which qSFC doesn't have yet`);
        break;
      }
      const dims = Number(attr(m, "Dimension") ?? "0");
      if (dims > 0) member.dims = dims;
      decl.members.push(member);
    }
    if (!skipped.has(key(name))) decls.set(key(name), decl);
  }
  // a type using a skipped type is skipped too
  for (let changed = true; changed; ) {
    changed = false;
    for (const [k, d] of decls) {
      const bad = d.members.find((m) => m.udt !== undefined && !decls.has(key(m.udt)) && !fbdType(m.udt));
      if (bad) {
        skipped.set(k, `${d.name.text} uses ${bad.udt}, which is left out`);
        decls.delete(k);
        changed = true;
      }
    }
  }
  const list = [...decls.values()];
  // the FBD structures are Logix's: known, never written as `type` blocks
  return { table: typeTable([...list, ...FBD_TYPES]), decls: list, skipped };
}

/** The `type` blocks for the given types (and those they use), in the order of the file. */
export function typeBlocks(types: ImportedTypes, used: Iterable<string>): string[] {
  const wanted = new Set<string>();
  const add = (n: string): void => {
    const t = types.table.get(key(n));
    if (!t || wanted.has(key(n))) return;
    wanted.add(key(n));
    for (const m of t.members) if (m.udt) add(m.udt);
  };
  for (const n of used) add(n);
  // one line: a description written on several lines in Studio is joined
  const quote = (s: string): string => `"${s.replace(/\s*\n\s*/g, " ").replace(/"/g, "'")}"`;
  return types.decls
    .filter((t) => wanted.has(key(t.name.text)))
    .flatMap((t) => {
      if (t.stringLen !== undefined) return [`type ${t.name.text} : STRING[${t.stringLen}]${t.description ? ` ${quote(t.description)}` : ""}`, ""];
      const w = Math.max(...t.members.map((m) => m.name.text.length));
      const typeText = (m: TypeMember): string => {
        const base = m.udt ?? m.type!;
        return m.dims !== undefined ? `ARRAY[0..${m.dims - 1}] OF ${base}` : base;
      };
      const tw = Math.max(...t.members.map((m) => typeText(m).length));
      const right = (m: TypeMember): string => `${typeText(m)}${m.alias !== undefined ? ` alias ${m.alias}` : ""}`;
      const rw = Math.max(...t.members.map((m) => right(m).length));
      return [
        `type ${t.name.text}${t.description ? ` ${quote(t.description)}` : ""}`,
        ...t.members.map((m) => `  ${m.name.text.padEnd(w)} : ${m.description ? `${right(m).padEnd(rw)}  ${quote(m.description)}` : right(m)}`),
        "end",
        "",
      ];
    });
}

/** The leaves of a tag's Decorated data, as (path, value written in the L5X). */
export function leavesOf(el: ScanElement, path: string, out: Array<[string, string]>): void {
  const child = (name: string): string => (path ? `${path}.${name}` : name);
  const type = (attr(el, "DataType") ?? "").toUpperCase();
  // a STRING, or a string type's (its DATA is ASCII)
  const isString = type === "STRING" || el.children.some((c) => (attr(c, "Name") ?? "").toLowerCase() === "data" && attr(c, "Radix") === "ASCII");
  if ((el.name === "Structure" || el.name === "StructureMember") && isString) {
    const data = el.children.find((c) => (attr(c, "Name") ?? "").toLowerCase() === "data");
    out.push([path, data?.text.trim() ?? ""]);
    return;
  }
  if ((el.name === "Structure" || el.name === "StructureMember") && (type === "TIMER" || type === "COUNTER")) {
    const pre = el.children.find((c) => (attr(c, "Name") ?? "").toLowerCase() === "pre");
    out.push([path, attr(pre ?? el, "Value") ?? "0"]);
    return;
  }
  for (const c of el.children) {
    const name = attr(c, "Name") ?? "";
    if (c.name === "DataValueMember") out.push([child(name), decodeRadix(attr(c, "Value") ?? "0", attr(c, "DataType"))]);
    else if (c.name === "StructureMember") leavesOf(c, child(name), out);
    else if (c.name === "ArrayMember" || c.name === "Array") {
      const base = c.name === "Array" ? path : child(name);
      for (const e of c.children.filter((x) => x.name === "Element")) {
        const i = /\d+/.exec(attr(e, "Index") ?? "")?.[0] ?? "0";
        const v = attr(e, "Value");
        if (v !== undefined) out.push([`${base}[${i}]`, decodeRadix(v, attr(c, "DataType"))]);
        else if (e.children[0]) leavesOf(e.children[0], `${base}[${i}]`, out);
      }
    }
  }
}

/** Whether `path` ends on an alias member (a bit of another member). */
function aliasAt(table: TypeTable, shape: Shape, path: string): boolean {
  const m = /^(.*?)\.?([A-Za-z_]\w*)$/.exec(path);
  if (!m) return false;
  const owner = m[1] ? resolvePath(table, shape, m[1]).shape : shape;
  if (!owner || owner.type !== "STRUCT" || owner.udt === undefined || owner.dims !== undefined) return false;
  return table.get(key(owner.udt))?.members.find((x) => key(x.name.text) === key(m[2]!))?.alias !== undefined;
}

/** An FBD structure's members whose value isn't the program's (6c): what the instruction sets, and EnableIn (set by default). */
const FBD_STATE = new Set(["enablein", "enableout", "acc", "en", "tt", "dn", "status", "cu", "cd", "ov", "un", "outputbit"]);

/** `t.ACC`, `[1].DN` of an FBD structure: a snapshot of the controller's state, not kept. */
function fbdState(table: TypeTable, shape: Shape, path: string): boolean {
  const m = /^(.*?)\.?([A-Za-z_]\w*)$/.exec(path);
  if (!m || !FBD_STATE.has(m[2]!.toLowerCase())) return false;
  const owner = m[1] ? resolvePath(table, shape, m[1]).shape : shape;
  return !!owner && owner.dims === undefined && table.get(key(owner.udt ?? ""))?.builtin === true;
}

/** The value lines of a tag of a structure type (or an array of them), from its Decorated data. */
export function valueLines(types: ImportedTypes, shape: Shape, decorated: ScanElement | undefined): string[] {
  if (!decorated) return [];
  const leaves: Array<[string, string]> = [];
  if (decorated.name === "Array") leavesOf({ ...decorated, children: [decorated] } as ScanElement, "", leaves);
  else leavesOf(decorated, "", leaves);
  const out: string[] = [];
  for (const [path, raw] of leaves) {
    const r = resolvePath(types.table, shape, path);
    if (!r.shape) continue;
    // an alias member's value is its target's bit: not written again
    if (aliasAt(types.table, shape, path) || fbdState(types.table, shape, path)) continue;
    const t = r.shape.type;
    let v: string | undefined;
    if (t === "STRING") {
      const s = raw.startsWith("'") ? readStringLiteral(raw, 0).value : "";
      if (s) v = stringLiteral(s);
    } else if (raw !== "" && Number(raw) !== 0 && Number.isFinite(Number(raw))) {
      v = t === "BOOL" ? "1" : t === "TIMER" && Number.isInteger(Number(raw)) && Number(raw) > 0 ? formatDuration(Number(raw)) : raw;
    }
    if (v !== undefined) out.push(`  ${path} = ${v}`);
  }
  return out;
}
