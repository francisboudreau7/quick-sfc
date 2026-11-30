/**
 * User-defined structures in the L5X (Phase 6a-4): their `<DataType>` definitions in the
 * export's context, and the data of a tag of a structure type (or an array of them).
 *
 * As Studio writes them:
 *  - a definition: `<DataType Name Family="NoFamily" Class="User">`, its `<Members>` (each with
 *    `Dimension` and a Radix: Decimal, Float, or NullType for STRING / TIMER / structures), its
 *    `<Dependencies>` (testpack/tp19_udt_machine.L5X);
 *  - BOOL members packed 8 per hidden SINT member named `ZZZZZZZZZZ…`, each BOOL a `BIT` member
 *    with `Target` and `BitNumber` (LogixLibraries, CIP_GetAttrAll_EthernetLink_AOI.L5X);
 *  - a tag's Decorated data: `<Structure>`, its `DataValueMember` / `StructureMember` /
 *    `ArrayMember` (tp19); its L5K data: the members in order, nested in `[…]`, a hidden SINT
 *    holding its BOOLs.
 * UNVERIFIED as a whole by a Studio import of a qSFC export (test pack tp22).
 */
import { key, type TagType, type TypeDecl, type TypeMember } from "../model/ast.js";
import { shapeOf, usedTypes, type Shape, type TypeTable } from "../model/structs.js";
import { STRING_MAX, stringL5K, stringLiteral } from "../model/types.js";
import { cdata, description, realL5K, realShown } from "./encode.js";

/** The values given (path, lower case, → value). */
export type Values = ReadonlyMap<string, number | string>;

/** A member as stored: a hidden SINT holding up to 8 BOOLs, or the member itself. */
type Physical = { host: string; bits: TypeMember[] } | { member: TypeMember; shape: Shape };

/** Members as stored: consecutive BOOL members share a hidden SINT, 8 at most. */
function physical(t: TypeDecl): Physical[] {
  const out: Physical[] = [];
  let host: { host: string; bits: TypeMember[] } | undefined;
  for (const m of t.members) {
    const s = shapeOf(m);
    if (!s) continue;
    if (s.type === "BOOL" && s.dims === undefined) {
      if (!host || host.bits.length === 8) {
        host = { host: `ZZZZZZZZZZ${t.name.text.slice(0, 10)}${out.length}`, bits: [] };
        out.push(host);
      }
      host.bits.push(m);
      continue;
    }
    host = undefined;
    out.push({ member: m, shape: s });
  }
  return out;
}

const radixOf = (s: Shape): string =>
  s.type === "REAL" ? "Float" : s.type === "STRING" || s.type === "TIMER" || s.type === "COUNTER" || s.type === "STRUCT" ? "NullType" : "Decimal";

/** The type name Studio writes for a shape (`DINT`, `Pump`). */
const typeName = (s: Shape): string => (s.type === "STRUCT" ? s.udt! : s.type);

/** The `<DataType>` definitions of `names` and of every type they use, sorted by name (as Studio). */
export function dataTypeLines(table: TypeTable, names: Iterable<string>): string[] {
  const all = new Set<string>();
  for (const n of names) {
    if (!table.has(key(n))) continue;
    all.add(key(n));
    for (const u of usedTypes(table, n)) all.add(u);
  }
  const sorted = [...all].map((k) => table.get(k)!).sort((a, b) => (key(a.name.text) < key(b.name.text) ? -1 : 1));
  return sorted.flatMap((t) => {
    const members = physical(t).flatMap((p) => {
      if ("host" in p) {
        return [
          `<Member Name="${p.host}" DataType="SINT" Dimension="0" Radix="Decimal" Hidden="true" ExternalAccess="Read/Write"/>`,
          ...p.bits.flatMap((b, i) => memberLines(b, `DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="${p.host}" BitNumber="${i}"`)),
        ];
      }
      const s = p.shape;
      return memberLines(p.member, `DataType="${typeName(s)}" Dimension="${s.dims ?? 0}" Radix="${radixOf(s)}" Hidden="false"`);
    });
    const deps = [...new Set(t.members.filter((m) => m.type === "STRUCT" && m.udt).map((m) => m.udt!))];
    return [
      `<DataType Name="${t.name.text}" Family="NoFamily" Class="User">`,
      ...description(t.description),
      "<Members>",
      ...members,
      "</Members>",
      ...(deps.length ? ["<Dependencies>", ...deps.map((d) => `<Dependency Type="DataType" Name="${table.get(key(d))?.name.text ?? d}"/>`), "</Dependencies>"] : []),
      "</DataType>",
    ];
  });
}

function memberLines(m: TypeMember, attrs: string): string[] {
  const head = `<Member Name="${m.name.text}" ${attrs} ExternalAccess="Read/Write"`;
  return m.description ? [`${head}>`, ...description(m.description), "</Member>"] : [`${head}/>`];
}

const child = (path: string, name: string): string => (path ? `${path}.${name}` : name);
const at = (values: Values, path: string): number | string | undefined => values.get(path.toLowerCase());
const num = (values: Values, path: string): number => {
  const v = at(values, path);
  return typeof v === "number" ? v : 0;
};
const text = (values: Values, path: string): string => {
  const v = at(values, path);
  return typeof v === "string" ? v : "";
};
const element = (s: Shape): Shape => (s.udt !== undefined ? { type: s.type, udt: s.udt } : { type: s.type });

/** The L5K data of what `path` holds. */
export function l5kOf(table: TypeTable, s: Shape, values: Values, path: string): string {
  if (s.dims !== undefined) {
    const el = element(s);
    if (s.type === "BOOL") {
      const words: number[] = [];
      for (let w = 0; w < s.dims; w += 32) {
        let word = 0;
        for (let i = w; i < Math.min(w + 32, s.dims); i++) if (num(values, `${path}[${i}]`)) word |= 1 << (i - w);
        words.push(word);
      }
      return `[${words.join(",")}]`;
    }
    return `[${[...Array(s.dims).keys()].map((i) => l5kOf(table, el, values, `${path}[${i}]`)).join(",")}]`;
  }
  switch (s.type) {
    case "STRUCT": {
      const t = table.get(key(s.udt!));
      if (!t) return "[]";
      const parts = physical(t).map((p) => {
        if ("host" in p) return String(p.bits.reduce((acc, b, i) => (num(values, child(path, b.name.text)) ? acc | (1 << i) : acc), 0));
        return l5kOf(table, p.shape, values, child(path, p.member.name.text));
      });
      return `[${parts.join(",")}]`;
    }
    case "STRING":
      return stringL5K(text(values, path));
    case "TIMER":
    case "COUNTER":
      return `[0,${num(values, path)},0]`;
    case "REAL":
      return realL5K(num(values, path));
    case "BOOL":
      return num(values, path) ? "1" : "0";
    default:
      return String(num(values, path));
  }
}

/** A STRING's members (LEN, DATA), as in Studio's structures. */
function stringMembers(v: string): string[] {
  const chars = [...v].slice(0, STRING_MAX);
  return [
    `<DataValueMember Name="LEN" DataType="DINT" Radix="Decimal" Value="${chars.length}"/>`,
    '<DataValueMember Name="DATA" DataType="STRING" Radix="ASCII">',
    cdata(stringLiteral(chars.join("")).replace(/]]>/g, "]]$3E")),
    "</DataValueMember>",
  ];
}

function timerMembers(type: TagType, pre: number): string[] {
  const bits = type === "TIMER" ? ["EN", "TT", "DN"] : ["CU", "CD", "DN", "OV", "UN"];
  return [
    `<DataValueMember Name="PRE" DataType="DINT" Radix="Decimal" Value="${pre}"/>`,
    '<DataValueMember Name="ACC" DataType="DINT" Radix="Decimal" Value="0"/>',
    ...bits.map((b) => `<DataValueMember Name="${b}" DataType="BOOL" Value="0"/>`),
  ];
}

/** A leaf's value as Decorated data shows it. */
const shown = (type: TagType, v: number): string => (type === "REAL" ? realShown(v) : type === "BOOL" ? (v ? "1" : "0") : String(v));

/** The inside of a structure (its members' Decorated data). */
function structureBody(table: TypeTable, udt: string, values: Values, path: string): string[] {
  const t = table.get(key(udt));
  return (t?.members ?? []).flatMap((m) => {
    const s = shapeOf(m);
    return s ? memberData(table, m.name.text, s, values, child(path, m.name.text)) : [];
  });
}

/** One member's Decorated data inside a structure. */
function memberData(table: TypeTable, name: string, s: Shape, values: Values, path: string): string[] {
  if (s.dims !== undefined) {
    const el = element(s);
    return [
      `<ArrayMember Name="${name}" DataType="${typeName(s)}" Dimensions="${s.dims}" Radix="${radixOf(s)}">`,
      ...[...Array(s.dims).keys()].flatMap((i) => elementData(table, el, values, `${path}[${i}]`, i)),
      "</ArrayMember>",
    ];
  }
  switch (s.type) {
    case "STRUCT":
      return [`<StructureMember Name="${name}" DataType="${s.udt}">`, ...structureBody(table, s.udt!, values, path), "</StructureMember>"];
    case "STRING":
      return [`<StructureMember Name="${name}" DataType="STRING">`, ...stringMembers(text(values, path)), "</StructureMember>"];
    case "TIMER":
    case "COUNTER":
      return [`<StructureMember Name="${name}" DataType="${s.type}">`, ...timerMembers(s.type, num(values, path)), "</StructureMember>"];
    case "BOOL":
      return [`<DataValueMember Name="${name}" DataType="BOOL" Value="${num(values, path) ? 1 : 0}"/>`];
    default:
      return [`<DataValueMember Name="${name}" DataType="${s.type}" Radix="${radixOf(s)}" Value="${shown(s.type, num(values, path))}"/>`];
  }
}

/** One array element's Decorated data. */
function elementData(table: TypeTable, el: Shape, values: Values, path: string, i: number): string[] {
  switch (el.type) {
    case "STRUCT":
      return [`<Element Index="[${i}]">`, `<Structure DataType="${el.udt}">`, ...structureBody(table, el.udt!, values, path), "</Structure>", "</Element>"];
    case "STRING":
      return [`<Element Index="[${i}]">`, '<Structure DataType="STRING">', ...stringMembers(text(values, path)), "</Structure>", "</Element>"];
    case "TIMER":
    case "COUNTER":
      return [`<Element Index="[${i}]">`, `<Structure DataType="${el.type}">`, ...timerMembers(el.type, num(values, path)), "</Structure>", "</Element>"];
    default:
      return [`<Element Index="[${i}]" Value="${shown(el.type, num(values, path))}"/>`];
  }
}

/** The Decorated data of a structure tag, or of an array of structures. */
export function structTagDecorated(table: TypeTable, s: Shape, values: Values): string[] {
  if (s.dims !== undefined) {
    const el = element(s);
    return [`<Array DataType="${typeName(s)}" Dimensions="${s.dims}">`, ...[...Array(s.dims).keys()].flatMap((i) => elementData(table, el, values, `[${i}]`, i)), "</Array>"];
  }
  return [`<Structure DataType="${s.udt}">`, ...structureBody(table, s.udt!, values, ""), "</Structure>"];
}

