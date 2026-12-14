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
import { type AoiDecl, key, type TagType, type TypeDecl, type TypeMember } from "../model/ast.js";
import { shapeOf, stringLength, usedTypes, type Shape, type TypeTable } from "../model/structs.js";
import { integerText, isFloat, STRING_MAX, stringL5K, stringLiteral } from "../model/types.js";
import { cdata, description, lrealL5K, realL5K, realShown } from "./encode.js";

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
    if (m.alias !== undefined) {
      // a bit of another member (`Enabled : BOOL alias Status.0`): Studio's BIT with its Target
      out.push({ member: m, shape: s });
      continue;
    }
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
  isFloat(s.type) ? "Float" : s.type === "STRING" || s.type === "TIMER" || s.type === "COUNTER" || s.type === "STRUCT" ? "NullType" : "Decimal";

/** The type name Studio writes for a shape (`DINT`, `Pump`). */
const typeName = (s: Shape): string => (s.type === "STRUCT" || (s.type === "STRING" && s.udt !== undefined) ? s.udt! : s.type);

/** The `<DataType>` definitions of `names` and of every type they use, sorted by name (as Studio). */
export function dataTypeLines(table: TypeTable, names: Iterable<string>): string[] {
  const all = new Set<string>();
  for (const n of names) {
    if (!table.has(key(n))) continue;
    all.add(key(n));
    for (const u of usedTypes(table, n)) all.add(u);
  }
  // an Add-On Instruction is written apart (src/l5x/aoi.ts); Logix defines the FBD structures itself
  for (const k of [...all]) if (table.get(k)!.aoi || table.get(k)!.builtin) all.delete(k);
  const sorted = [...all].map((k) => table.get(k)!).sort((a, b) => (key(a.name.text) < key(b.name.text) ? -1 : 1));
  return sorted.flatMap((t) => {
    if (t.stringLen !== undefined) {
      // a string type, as Studio writes one (LogixLibraries' STR_40): LEN, then DATA of its length
      return [
        `<DataType Name="${t.name.text}" Family="StringFamily" Class="User">`,
        ...description(t.description),
        "<Members>",
        '<Member Name="LEN" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/>',
        `<Member Name="DATA" DataType="SINT" Dimension="${t.stringLen}" Radix="ASCII" Hidden="false" ExternalAccess="Read/Write"/>`,
        "</Members>",
        "</DataType>",
      ];
    }
    const members = physical(t).flatMap((p) => {
      if ("host" in p) {
        return [
          `<Member Name="${p.host}" DataType="SINT" Dimension="0" Radix="Decimal" Hidden="true" ExternalAccess="Read/Write"/>`,
          ...p.bits.flatMap((b, i) => memberLines(b, `DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="${p.host}" BitNumber="${i}"`)),
        ];
      }
      const s = p.shape;
      if (p.member.alias !== undefined) {
        const [target, bit] = p.member.alias.split(".");
        return memberLines(p.member, `DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="${target}" BitNumber="${bit}"`);
      }
      return memberLines(p.member, `DataType="${typeName(s)}" Dimension="${s.dims ?? 0}" Radix="${radixOf(s)}" Hidden="false"`);
    });
    // Logix's own FBD structures aren't dependencies (LogixLibraries' ST_MBTCP_Diag lists none)
    const deps = [...new Set(t.members.filter((m) => (m.type === "STRUCT" || m.type === "STRING") && m.udt && !table.get(key(m.udt))?.builtin).map((m) => m.udt!))];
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

/** A list's L5K, or undefined when one of its parts has none. */
const list = (parts: Array<string | undefined>): string | undefined => (parts.some((p) => p === undefined) ? undefined : `[${parts.join(",")}]`);

/**
 * An FBD_TIMER's L5K at rest (6c): input bits (EnableIn 1, TimerEnable 2, Reset 4 **[Verify]**),
 * output bits (EnableOut 1, EN 2, TT 4, DN 8), PRE, ACC, then Studio's own words as LogixLibraries'
 * exports show them (`[1,0,0,0,0,0,0,0,0,4,0,0]`, `[3,11,460,460,…]`). FBD_COUNTER and
 * FBD_ONESHOT: no L5K known (undefined: the tag goes out in Decorated data only **[Verify]**).
 */
function fbdL5K(type: string, values: Values, path: string): string | undefined {
  if (type !== "FBD_TIMER") return undefined;
  const bits = (names: string[]): number => names.reduce((acc, n, i) => (num(values, child(path, n)) ? acc | (1 << i) : acc), 0);
  const inputs = bits(["EnableIn", "TimerEnable", "Reset"]);
  const outputs = bits(["EnableOut", "EN", "TT", "DN"]);
  return `[${inputs},${outputs},${num(values, child(path, "PRE"))},${num(values, child(path, "ACC"))},0,0,0,0,0,4,0,0]`;
}

/** An FBD structure's values with EnableIn set where none is given (Logix's default). */
function fbdDefaults(values: Values, path: string): Values {
  const k = child(path, "EnableIn").toLowerCase();
  return values.has(k) ? values : new Map([...values, [k, 1]]);
}

/** The L5K data of what `path` holds; undefined when Logix's layout isn't known (an FBD_COUNTER inside). */
export function l5kOf(table: TypeTable, s: Shape, values: Values, path: string): string | undefined {
  if (s.dims !== undefined) {
    const el = element(s);
    if (s.type === "BOOL") {
      // inside a structure, one value per element, in binary (LogixLibraries' ST_MBTCP_ClientData:
      // BOOL[1024] is 1024 values `2#1,2#0,…`)
      return `[${[...Array(s.dims).keys()].map((i) => (num(values, `${path}[${i}]`) ? "2#1" : "2#0")).join(",")}]`;
    }
    return list([...Array(s.dims).keys()].map((i) => l5kOf(table, el, values, `${path}[${i}]`)));
  }
  switch (s.type) {
    case "STRUCT": {
      const t = table.get(key(s.udt!));
      if (!t) return "[]";
      if (t.aoi) return aoiL5K(table, t.aoi, withDefaults(t.aoi, values, path), path);
      if (t.builtin) return fbdL5K(t.name.text, fbdDefaults(values, path), path);
      const parts = physical(t).filter((p) => !("member" in p && p.member.alias !== undefined)).map((p) => {
        if ("host" in p) return String(p.bits.reduce((acc, b, i) => (num(values, child(path, b.name.text)) ? acc | (1 << i) : acc), 0));
        return l5kOf(table, p.shape, values, child(path, p.member.name.text));
      });
      return list(parts);
    }
    case "STRING":
      return stringL5K(text(values, path), stringLength(table, s.udt));
    case "TIMER":
    case "COUNTER":
      return `[0,${num(values, path)},0]`;
    case "REAL":
      return realL5K(num(values, path));
    case "LREAL":
      return lrealL5K(num(values, path));
    case "BOOL":
      return num(values, path) ? "1" : "0";
    default:
      return integerText(s.type, num(values, path));
  }
}

/** A STRING's members (LEN, DATA), as in Studio's structures; a string type's DATA carries its name. */
function stringMembers(v: string, family = "STRING", max = STRING_MAX): string[] {
  const chars = [...v].slice(0, max);
  return [
    `<DataValueMember Name="LEN" DataType="DINT" Radix="Decimal" Value="${chars.length}"/>`,
    `<DataValueMember Name="DATA" DataType="${family}" Radix="ASCII">`,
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
const shown = (type: TagType, v: number): string => (isFloat(type) ? realShown(v) : type === "BOOL" ? (v ? "1" : "0") : integerText(type, v));

/** The inside of a structure (its members' Decorated data). */
function structureBody(table: TypeTable, udt: string, values: Values, path: string): string[] {
  const t = table.get(key(udt));
  if (t?.aoi) values = withDefaults(t.aoi, values, path);
  if (t?.builtin) values = fbdDefaults(values, path);
  return (t?.members ?? []).flatMap((m) => {
    const s = shapeOf(m);
    if (t?.builtin && m.name.text === "Status") {
      // as Studio shows it (LogixLibraries): in hex
      const v = (num(values, child(path, "Status")) >>> 0).toString(16).toUpperCase().padStart(8, "0");
      return [`<DataValueMember Name="Status" DataType="DINT" Radix="Hex" Value="16#${v.slice(0, 4)}_${v.slice(4)}"/>`];
    }
    if (s && m.alias !== undefined && !t?.aoi) {
      // a bit of another member shows that bit
      const [target, bit] = m.alias.split(".");
      const v = BigInt(Math.trunc(num(values, child(path, target!))));
      return [`<DataValueMember Name="${m.name.text}" DataType="BOOL" Value="${(v >> BigInt(bit!)) & 1n}"/>`];
    }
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
      return [`<StructureMember Name="${name}" DataType="${typeName(s)}">`, ...stringMembers(text(values, path), typeName(s), stringLength(table, s.udt)), "</StructureMember>"];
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
      return [`<Element Index="[${i}]">`, `<Structure DataType="${typeName(el)}">`, ...stringMembers(text(values, path), typeName(el), stringLength(table, el.udt)), "</Structure>", "</Element>"];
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

/** A shape's Decorated data on its own (an Add-On Instruction's default data, Phase 6b). */
export function decoratedOf(table: TypeTable, s: Shape, values: Values, path = ""): string[] {
  if (s.dims !== undefined) {
    if (s.type === "STRUCT") return structTagDecorated(table, s, values);
    const el = element(s);
    const radix = radixOf(s) === "NullType" ? "" : ` Radix="${radixOf(s)}"`;
    return [`<Array DataType="${typeName(s)}" Dimensions="${s.dims}"${radix}>`, ...[...Array(s.dims).keys()].flatMap((i) => elementData(table, el, values, `${path}[${i}]`, i)), "</Array>"];
  }
  switch (s.type) {
    case "STRUCT":
      return [`<Structure DataType="${s.udt}">`, ...structureBody(table, s.udt!, values, path), "</Structure>"];
    case "STRING":
      return [`<Structure DataType="${typeName(s)}">`, ...stringMembers(text(values, path), typeName(s), stringLength(table, s.udt)), "</Structure>"];
    case "TIMER":
    case "COUNTER":
      return [`<Structure DataType="${s.type}">`, ...timerMembers(s.type, num(values, path)), "</Structure>"];
    default:
      return [`<DataValue DataType="${s.type}" Radix="${radixOf(s)}" Value="${shown(s.type, num(values, path))}"/>`];
  }
}

/** An instance's values with its instruction's defaults where none is given; EnableIn is 1. */
function withDefaults(aoi: AoiDecl, values: Values, path: string): Values {
  const out = new Map(values);
  const put = (name: string, v: number | string | undefined): void => {
    const k = child(path, name).toLowerCase();
    if (v !== undefined && !out.has(k)) out.set(k, v);
  };
  put("EnableIn", 1);
  for (const p of aoi.params) if (p.alias === undefined) put(p.name.text, p.initialText ?? p.initial);
  // an alias shows what it stands for (a bit of an integer, an element, a member)
  for (const p of aoi.params) {
    if (p.alias === undefined) continue;
    const bit = /^(.*)\.(\d+)$/.exec(p.alias);
    const target = out.get(child(path, bit ? bit[1]! : p.alias).toLowerCase());
    if (typeof target === "number") put(p.name.text, bit ? Number((BigInt(Math.trunc(target)) >> BigInt(bit[2]!)) & 1n) : target);
    else if (typeof target === "string" && !bit) put(p.name.text, target);
  }
  return out;
}

/**
 * An Add-On Instruction instance's L5K data: first its BOOLs packed in DINTs (EnableIn bit 0,
 * EnableOut bit 1, the BOOL Input and Output parameters, then the BOOL local tags), then the
 * other parameters and local tags in order; InOut parameters aren't stored. As Studio writes it:
 * GEMMA `[20972843]` (testpack/tp17), RTC_PulseGen `[63,1000,…]` (LogixLibraries). More than 32
 * BOOLs (a second DINT): UNVERIFIED.
 */
function aoiL5K(table: TypeTable, aoi: AoiDecl, values: Values, path: string): string | undefined {
  // an InOut parameter is a reference and an alias stands for another member: neither is stored
  const stored = aoi.params.filter((p) => p.usage !== "inout" && p.alias === undefined);
  const ordered = [...stored.filter((p) => p.usage !== "local"), ...stored.filter((p) => p.usage === "local")];
  const isBit = (p: TypeMember): boolean => p.type === "BOOL" && p.dims === undefined;
  const bits = ["EnableIn", "EnableOut", ...ordered.filter(isBit).map((p) => p.name.text)];
  const words: number[] = [];
  bits.forEach((b, i) => {
    if (i % 32 === 0) words.push(0);
    if (num(values, child(path, b))) words[words.length - 1]! |= 1 << i % 32;
  });
  const rest = ordered.filter((p) => !isBit(p)).flatMap((p) => {
    const s = shapeOf(p);
    return s ? [l5kOf(table, s, values, child(path, p.name.text))] : [];
  });
  return list([...words.map((w) => String(w | 0)), ...rest]);
}
