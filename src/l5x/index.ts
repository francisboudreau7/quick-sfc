/**
 * L5X writer (Studio 5000, Program-level export) and self-check.
 * Serialization follows l5xgen.py / L5X_GUIDE.md, verified by real imports.
 */
import { integerText, isFloat, STRING_MAX, stringL5K, stringLiteral, type IntegerType } from "../model/types.js";
import { escapeXml } from "../escape.js";
import type { Qualifier } from "../model/ast.js";
import type { Graph, GStep, TagInfo } from "../model/graph.js";
import type { L5XPositions } from "../model/positions.js";
import { cdata, description, lrealL5K, realL5K } from "./encode.js";
import { dataTypeLines, l5kOf, structTagDecorated } from "./structs.js";
import { programTypes, stringLength, typeTable, type Shape, type TypeTable } from "../model/structs.js";
import type { AoiDecl, ModuleDecl, TypeDecl } from "../model/ast.js";
import { moduleAt } from "../model/modules.js";
import { aoiDefinitionLines } from "./aoi.js";
import { wrapCondition } from "./wrap.js";
import { descendants, parseXml, textOf, XmlError, type XmlElement } from "./xml.js";

export { parseXml, XmlError } from "./xml.js";
export type { XmlElement } from "./xml.js";

/** One routine of a program export (SPEC §4.5, §8.1). */
export type L5XRoutine =
  /** `hiddenLinks`: graph links `from-to` written with Show="false" (hidden wires). */
  | { kind: "sfc"; name: string; graph: Graph; positions: L5XPositions; hiddenLinks?: ReadonlySet<string> }
  /** ST routine: body lines, already rewritten (`call` → `JSR`, step references → operands). */
  | { kind: "st"; name: string; lines: string[] }
  /** Ladder routine (SPEC §4.6): each rung's neutral text (rewritten, ending with `;`) and comment. */
  | { kind: "ladder"; name: string; rungs: Array<{ text: string; comment?: string }> };

export interface L5XProgramOptions extends Omit<L5XOptions, "routineName"> {
  /** Default: the first routine. May be one of `outsideRoutines`. */
  mainRoutineName?: string;
  /** Routines of the program that aren't written (`uses`, SPEC §4.5). */
  outsideRoutines?: readonly string[];
  /** Action operand numbers used by other routines (`Action_005.Q` in the code): skipped. */
  reservedActions?: ReadonlySet<number>;
  /**
   * Steps and transitions (qSFC names, lower case) whose tags are controller tags (`sfc tags`,
   * SPEC §7.7); a step's action tags go with it.
   */
  controllerElements?: ReadonlySet<string>;
  /**
   * `program name "Title"` (SPEC §4.5): the Program's `<Description>`, right after the `<Program>`
   * start tag. VERIFIED by a Studio import of test pack tp13 (2026-11-30).
   */
  programDescription?: string;
  /** The file's `type` blocks (Phase 6a-4): the definitions the export's tags need go in its context. */
  types?: readonly TypeDecl[];
  /** The `module` lines (6d): an alias to a declared card's slot also refers to the card by its name. */
  modules?: readonly ModuleDecl[];
  /** The file's Add-On Instructions (Phase 6b), each with its routines as exported: all go in the context. */
  aois?: ReadonlyArray<{ decl: AoiDecl; routines: Array<Extract<L5XRoutine, { kind: "st" | "ladder" }>> }>;
}

export interface L5XOptions {
  programName: string;
  routineName: string;
  /** Default "32.01". */
  softwareRevision?: string;
  /** Default "QuickSFC". */
  controllerName?: string;
  /** Default: now. Injected in tests. Local time is used, as Studio does. */
  exportDate?: Date;
  /** Default true: step/transition names go to the descriptions of their tags. */
  describeElements?: boolean;
  /**
   * Default true: every step's action starts with a comment holding the step name
   * (`// fill`, or `// fill - Fill the tank` with a description). A step without an action
   * gets an action holding only that comment. Keeps the name visible in Studio even if tag
   * descriptions don't show beside the steps (test pack question).
   */
  nameComments?: boolean;
  /**
   * Default: same as `nameComments`. Hide the description boxes (HideDesc="true", the way Studio
   * stores a hidden description; verified by the tp01_hidden import, 2026-11-26). The names stay
   * in the tag descriptions, for the Tags list and the Phase 4 import.
   */
  hideDescriptions?: boolean;
}

/** First action line written when `nameComments` is on. Phase 4 import strips it. */
export function stepNameComment(name: string, description?: string): string {
  const desc = description?.replace(/\s*\r?\n\s*/g, " ").trim();
  return desc ? `// ${name} - ${desc}` : `// ${name}`;
}

/**
 * The L5X word of each action qualifier (L5X_GUIDE §6.2), the one table used by the writer and
 * by Tidy: the words of Rockwell's L5X schema (RSLogix5000_V32.xsd, SFCActionQualifierEnum),
 * VERIFIED by a Studio import of test pack tp12 (2026-11-30). S was `StoredUntilReset` before:
 * not a schema word.
 */
export const QUALIFIER_NAMES: Readonly<Record<Qualifier, string>> = {
  N: "NonStored",
  S: "Stored",
  R: "Reset",
  L: "TimeLimited",
  D: "TimeDelayed",
  P: "Pulse",
};

/**
 * The schema's words for the qualifiers qSFC doesn't write yet (PLAN, Later: P0 P1 SL SD DS),
 * so they are ready when it does, and the import can name them in its notes.
 */
export const OTHER_QUALIFIER_NAMES: Readonly<Record<string, string>> = {
  P1: "PulseRisingEdge",
  P0: "PulseFallingEdge",
  SL: "StoredTimeLimited",
  SD: "StoredTimeDelayed",
  DS: "TimeDelayedStored",
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function exportDate(d: Date): string {
  return (
    `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getFullYear()}`
  );
}

const EXPORT_OPTIONS =
  "References NoRawData L5KData DecoratedData Context Dependencies ForceProtectedEncoding AllProjDocTrans LogicalHierarchy";

const NAME_RULE = /^[A-Za-z_](?!.*__)[A-Za-z0-9_]{0,39}$/;

function assertName(name: string, what: string): void {
  if (!NAME_RULE.test(name) || name.endsWith("_")) {
    throw new Error(`L5X: invalid Studio name for ${what}: ${JSON.stringify(name)}`);
  }
}

const esc = escapeXml;

type Member = [name: string, type: string, value: string | number, radix: string | null];

/** A tag's data; without L5K when Logix's layout isn't known (an FBD_COUNTER, 6c **[Verify]**). */
function data(l5k: string | undefined, decorated: string[]): string[] {
  return [...(l5k !== undefined ? ['<Data Format="L5K">', cdata(l5k), "</Data>"] : []), '<Data Format="Decorated">', ...decorated, "</Data>"];
}

function structure(type: string, members: Member[]): string[] {
  return [
    `<Structure DataType="${type}">`,
    ...members.map(
      ([n, t, v, r]) => `<DataValueMember Name="${n}" DataType="${t}"${r ? ` Radix="${r}"` : ""} Value="${v}"/>`,
    ),
    "</Structure>",
  ];
}

interface TagLines {
  name: string;
  lines: string[];
  /** A controller tag (SPEC §7.7): written in the controller's context `<Tags>`. */
  controller?: boolean;
}

const atController = (t: TagLines, yes: boolean | undefined): TagLines => (yes ? { ...t, controller: true } : t);

function baseTag(name: string, type: string, body: string[], desc: string | undefined, radix: string | null, dims?: number): TagLines {
  const radixAttr = radix ? ` Radix="${radix}"` : "";
  const dimsAttr = dims !== undefined ? ` Dimensions="${dims}"` : "";
  return {
    name,
    lines: [
      `<Tag Name="${name}" TagType="Base" DataType="${type}"${dimsAttr}${radixAttr} Constant="false" ExternalAccess="Read/Write">`,
      ...description(desc),
      ...body,
      "</Tag>",
    ],
  };
}

/** Initial values (SPEC §7.4): the L5K / Decorated forms of Studio's own export (MainProgram.L5X). */
const boolTag = (name: string, desc?: string, v = 0) =>
  baseTag(name, "BOOL", data(`${v}`, [`<DataValue DataType="BOOL" Radix="Decimal" Value="${v}"/>`]), desc, "Decimal");

/** SINT, INT, DINT, LINT: the same shape as DINT's (MainProgram.L5X); SINT / INT / LINT UNVERIFIED (test pack tp18). */
const intTag = (type: IntegerType, name: string, desc?: string, v = 0) =>
  baseTag(name, type, data(integerText(type, v), [`<DataValue DataType="${type}" Radix="Decimal" Value="${integerText(type, v)}"/>`]), desc, "Decimal");


/** L5K `0.00000000e+000`, Decorated Radix Float `Value="0.0"`: VERIFIED against Studio's own exports (STATION2_MainProgram, tp17_aoi_machine: `8.00000000e+000`, `Value="8.0"`). */
const realTag = (name: string, desc?: string, v = 0, type: "REAL" | "LREAL" = "REAL") =>
  baseTag(
    name,
    type,
    data(type === "LREAL" ? lrealL5K(v) : realL5K(v), [`<DataValue DataType="${type}" Radix="Float" Value="${Number.isInteger(v) ? v.toFixed(1) : String(v)}"/>`]),
    desc,
    "Float",
  );

/** L5K `[control, PRE, ACC]` (verified in MainProgram.L5X: `[1803674,3000,0]`). */
/**
 * A STRING tag (Phase 6a-2): L5K `[LEN,'DATA']` (DATA padded to 82 characters) and Decorated LEN +
 * DATA, as the STRING members of Studio's own export (testpack/tp19_udt_machine.L5X). The tag line
 * itself (no Radix, as a TIMER's) is UNVERIFIED (test pack tp20). `]]>` can't sit in a CDATA: its `>`
 * is written `$3E`.
 */
/** A STRING tag, or a string type's (`STR_40`, decided 2026-11-30: its name, its length). */
function stringTag(name: string, desc: string | undefined, v = "", family = "STRING", max = STRING_MAX): TagLines {
  const safe = (t: string): string => t.replace(/]]>/g, "]]$3E");
  return baseTag(
    name,
    family,
    data(safe(stringL5K(v, max)), [
      `<Structure DataType="${family}">`,
      `<DataValueMember Name="LEN" DataType="DINT" Radix="Decimal" Value="${Math.min([...v].length, max)}"/>`,
      `<DataValueMember Name="DATA" DataType="${family}" Radix="ASCII">`,
      cdata(safe(stringLiteral([...v].slice(0, max).join("")))),
      "</DataValueMember>",
      "</Structure>",
    ]),
    desc,
    null,
  );
}

/**
 * An array tag (Phase 6a-3), one dimension. The tag line, L5K and Decorated forms of a DINT array
 * are Studio's own (LogixLibraries, Dev_MoxaEDS_Program.L5X: `Dimensions="2"`, `[31,0]`,
 * `<Array DataType="DINT" Dimensions="2" Radix="Decimal"><Element Index="[0]" Value="31"/>`);
 * elements that are structures (STRING, TIMER, COUNTER) are written as in Studio's arrays of
 * structures (testpack/tp19: `<Element Index="[0]"><Structure …>`). UNVERIFIED for REAL, BOOL
 * (L5K: 32 bits per DINT, as Logix stores them), STRING, TIMER, COUNTER (test pack tp21).
 */
function arrayTag(t: TagInfo, table: TypeTable): TagLines {
  const n = t.dims!;
  const type = t.type;
  // an array of a string type (`ARRAY[0..3] OF STR_40`): its name and its length
  const family = type === "STRING" && t.udt !== undefined ? t.udt : type;
  const max = stringLength(table, type === "STRING" ? t.udt : undefined);
  const at = new Map((t.elements ?? []).map((e) => [e.index, e.value]));
  const num = (i: number): number => (typeof at.get(i) === "number" ? (at.get(i) as number) : 0);
  const text = (i: number): string => (typeof at.get(i) === "string" ? (at.get(i) as string) : "");
  const indexes = [...Array(n).keys()];
  const radix = isFloat(type) ? "Float" : type === "STRING" || type === "TIMER" || type === "COUNTER" ? null : "Decimal";
  let l5k: string;
  let elements: string[];
  if (type === "STRING") {
    l5k = `[${indexes.map((i) => stringL5K(text(i), max)).join(",")}]`.replace(/]]>/g, "]]$3E");
    elements = indexes.flatMap((i) => [
      `<Element Index="[${i}]">`,
      `<Structure DataType="${family}">`,
      `<DataValueMember Name="LEN" DataType="DINT" Radix="Decimal" Value="${Math.min([...text(i)].length, max)}"/>`,
      `<DataValueMember Name="DATA" DataType="${family}" Radix="ASCII">`,
      cdata(stringLiteral([...text(i)].slice(0, max).join("")).replace(/]]>/g, "]]$3E")),
      "</DataValueMember>",
      "</Structure>",
      "</Element>",
    ]);
  } else if (type === "TIMER" || type === "COUNTER") {
    // each element's preset in its data, as a TIMER tag's (`TON(t[1],?,?)` reads it)
    l5k = `[${indexes.map((i) => `[0,${num(i)},0]`).join(",")}]`;
    const bits = type === "TIMER" ? ["EN", "TT", "DN"] : ["CU", "CD", "DN", "OV", "UN"];
    elements = indexes.flatMap((i) => [
      `<Element Index="[${i}]">`,
      ...structure(type, [["PRE", "DINT", num(i), "Decimal"], ["ACC", "DINT", 0, "Decimal"], ...bits.map((b): Member => [b, "BOOL", 0, null])]),
      "</Element>",
    ]);
  } else {
    if (type === "BOOL") {
      // 32 BOOLs per DINT word, bit 0 = element 0
      const words = indexes.filter((i) => i % 32 === 0).map((w) => indexes.slice(w, w + 32).reduce((acc, i) => (num(i) ? acc | (1 << (i - w)) : acc), 0));
      l5k = `[${words.join(",")}]`;
    } else l5k = `[${indexes.map((i) => (type === "REAL" ? realL5K(num(i)) : type === "LREAL" ? lrealL5K(num(i)) : integerText(type, num(i)))).join(",")}]`;
    const shown = (i: number): string => (isFloat(type) ? (Number.isInteger(num(i)) ? num(i).toFixed(1) : String(num(i))) : integerText(type, num(i)));
    elements = indexes.map((i) => `<Element Index="[${i}]" Value="${shown(i)}"/>`);
  }
  const head = `<Array DataType="${family}" Dimensions="${n}"${radix ? ` Radix="${radix}"` : ""}>`;
  return baseTag(t.name, family, data(l5k, [head, ...elements, "</Array>"]), t.description, radix, n);
}

const timerTag = (name: string, desc?: string, pre = 0) =>
  baseTag(
    name,
    "TIMER",
    data(
      `[0,${pre},0]`,
      structure("TIMER", [
        ["PRE", "DINT", pre, "Decimal"],
        ["ACC", "DINT", 0, "Decimal"],
        ["EN", "BOOL", 0, null],
        ["TT", "BOOL", 0, null],
        ["DN", "BOOL", 0, null],
      ]),
    ),
    desc,
    null,
  );

/** L5K `[control, PRE, ACC]` like TIMER. VERIFIED by a Studio import of tp16 (2026-11-30). */
const counterTag = (name: string, desc?: string, pre = 0) =>
  baseTag(
    name,
    "COUNTER",
    data(
      `[0,${pre},0]`,
      structure("COUNTER", [
        ["PRE", "DINT", pre, "Decimal"],
        ["ACC", "DINT", 0, "Decimal"],
        ["CU", "BOOL", 0, null],
        ["CD", "BOOL", 0, null],
        ["DN", "BOOL", 0, null],
        ["OV", "BOOL", 0, null],
        ["UN", "BOOL", 0, null],
      ]),
    ),
    desc,
    null,
  );

function sfcStepTag(name: string, pre: number, desc?: string): TagLines {
  const members: Member[] = [["Status", "DINT", "16#0000_0000", "Hex"]];
  for (const m of ["X", "FS", "SA", "LS", "DN", "OV", "AlarmEn", "AlarmLow", "AlarmHigh", "Reset", "PauseTimer"]) {
    members.push([m, "BOOL", 0, null]);
  }
  members.push(["PRE", "DINT", pre, "Decimal"]);
  for (const m of ["T", "TMax", "Count", "LimitLow", "LimitHigh"]) members.push([m, "DINT", 0, "Decimal"]);
  return baseTag(name, "SFC_STEP", data(`[0,${pre},0,0,0,0,0]`, structure("SFC_STEP", members)), desc, null);
}

/** `pre`: the action time (L and D) in ms; L5K is `[Status, PRE, T, Count]` (L5X_GUIDE §6). */
function sfcActionTag(name: string, pre = 0): TagLines {
  const members: Member[] = [
    ["Status", "DINT", "16#0000_0000", "Hex"],
    ["A", "BOOL", 0, null],
    ["Q", "BOOL", 0, null],
    ["PauseTimer", "BOOL", 0, null],
    ["PRE", "DINT", pre, "Decimal"],
    ["T", "DINT", 0, "Decimal"],
    ["Count", "DINT", 0, "Decimal"],
  ];
  return baseTag(name, "SFC_ACTION", data(`[0,${pre},0,0]`, structure("SFC_ACTION", members)), undefined, null);
}

function stLines(lines: string[]): string[] {
  const out = ["<STContent>"];
  lines.forEach((l, i) => out.push(`<Line Number="${i}">`, cdata(l), "</Line>"));
  out.push("</STContent>");
  return out;
}

const operand = (prefix: string, n: number) => `${prefix}_${pad(n, 3)}`;

/**
 * An I/O point of the `io` block (SPEC §7.6): an alias tag, no DataType and no Data. The shape
 * `TagType="Alias" Radix="Decimal" AliasFor=... ExternalAccess="Read/Write"` is VERIFIED for bit
 * aliases (L5X_GUIDE §4, reference export). Studio writes `Radix="Decimal"` on word aliases and
 * aliases of tag members too (STATION2 export: `Local:2:I.Ch0Data`, `Step_017.Count`); without it
 * Studio reported the word alias as "doesn't reference valid object" (2026-11-27). A declared REAL
 * takes `Float`. The `<Description>` inside an alias tag: VERIFIED (tp13, 2026-11-30).
 */
function aliasTag(name: string, address: string, desc: string | undefined, real = false): TagLines {
  if (!/^[A-Za-z_][\w:.\[\]]*$/.test(address)) throw new Error(`L5X: invalid I/O address ${JSON.stringify(address)}`);
  const radix = real && !/\.\d+$/.test(address) ? ' Radix="Float"' : ' Radix="Decimal"';
  const head = `<Tag Name="${name}" TagType="Alias"${radix} AliasFor="${address}" ExternalAccess="Read/Write"`;
  return { name, lines: desc ? [`${head}>`, ...description(desc), "</Tag>"] : [`${head}/>`] };
}

/**
 * Modules the alias tags point to, as `<Module Use="Reference">` context entries (L5X_GUIDE §3:
 * every module an alias refers to is listed, `Local` included). Only the first part of each
 * address is known (`Local`, `Rack1`); the module at a slot (`Local:1`) has a name of its own in
 * the project, which qSFC can't know. VERIFIED (tp13 imported, 2026-11-30): Studio accepts the
 * entries; an alias whose slot has no module is reported at Verify ("The target of this alias was
 * not found"), as expected.
 */
function moduleLines(tags: TagInfo[], modules: readonly ModuleDecl[] = []): string[] {
  const names = new Map<string, string>();
  for (const t of tags) {
    // an I/O path (`Local:1:I.Data.0`); an alias of a tag member (`Step_017.Count`) names no module
    const m = t.address?.includes(":") ? t.address.split(":")[0] : undefined;
    if (m && !names.has(m.toLowerCase())) names.set(m.toLowerCase(), m);
    // the card at that slot, by its name in the project (6d) [Verify]
    const card = t.address ? moduleAt(modules, t.address) : undefined;
    if (card && !names.has(card.name.text.toLowerCase())) names.set(card.name.text.toLowerCase(), card.name.text);
  }
  return [...names.values()]
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0))
    .flatMap((m) => [`<Module Use="Reference" Name="${m}">`, "</Module>"]);
}

/**
 * A MESSAGE tag (decided 2026-11-30): its setup as Studio writes it, `<Data Format="Message">`
 * with one `<MessageParameters>` attribute per value line, in their order (LogixLibraries'
 * System_Program). UNVERIFIED by a Studio import of a qSFC export; one without a setup is written
 * with `<MessageParameters MessageType="Unconfigured"/>`, the schema's word (set it up in Studio).
 */
function messageTag(t: TagInfo): TagLines {
  // MessageType is required (Rockwell's schema): `Unconfigured` when the file gives no setup [Verify]
  const values = t.values ?? [];
  const typed = values.some((v) => v.path.toLowerCase() === "messagetype");
  const attrs = (typed ? "" : ' MessageType="Unconfigured"') + values.map((v) => ` ${v.path}="${esc(String(v.value))}"`).join("");
  // no Constant attribute on a MESSAGE tag (Studio's own)
  const lines = baseTag(t.name, "MESSAGE", ['<Data Format="Message">', `<MessageParameters${attrs}/>`, "</Data>"], t.description, null);
  lines.lines[0] = lines.lines[0]!.replace(' Constant="false"', "");
  return lines;
}

/** A tag of a structure type, or an array of them (Phase 6a-4): src/l5x/structs.ts. */
function structTag(t: TagInfo, table: TypeTable): TagLines {
  const s: Shape = t.dims !== undefined ? { type: "STRUCT", udt: t.udt!, dims: t.dims } : { type: "STRUCT", udt: t.udt! };
  const values = new Map((t.values ?? []).map((v) => [v.path.toLowerCase(), v.value]));
  return baseTag(t.name, t.udt!, data(l5kOf(table, s, values, ""), structTagDecorated(table, s, values)), t.description, null, t.dims);
}

function userTag(t: TagInfo, table: TypeTable): TagLines {
  assertName(t.name, "tag");
  if (t.address !== undefined) return aliasTag(t.name, t.address, t.description, t.declared && isFloat(t.type));
  if (t.type === "STRUCT" && t.udt !== undefined) return structTag(t, table);
  if (t.dims !== undefined) return arrayTag(t, table);
  switch (t.type) {
    case "BOOL":
      return boolTag(t.name, t.description, t.initial ? 1 : 0);
    case "SINT":
    case "INT":
    case "DINT":
    case "LINT":
    case "USINT":
    case "UINT":
    case "UDINT":
    case "ULINT":
      return intTag(t.type, t.name, t.description, t.initial);
    case "REAL":
    case "LREAL":
      return realTag(t.name, t.description, t.initial, t.type);
    case "MESSAGE":
      return messageTag(t);
    case "STRING":
      return t.udt !== undefined ? stringTag(t.name, t.description, t.initialText, t.udt, stringLength(table, t.udt)) : stringTag(t.name, t.description, t.initialText);
    case "SFC_STEP":
      return sfcStepTag(t.name, t.initial ?? 0, t.description);
    case "SFC_ACTION":
      return sfcActionTag(t.name, 0);
    case "TIMER":
      return timerTag(t.name, t.description, t.initial);
    case "COUNTER":
      return counterTag(t.name, t.description, t.initial);
    default:
      throw new Error(`L5X: unsupported tag type ${String(t.type)} for ${t.name}`);
  }
}

function stepDescription(s: GStep): string {
  return s.description ? `${s.name}\r\n${s.description}` : s.name;
}

/** One SFC routine program (the Phase 1 export). */
export function writeL5X(graph: Graph, positions: L5XPositions, tags: TagInfo[], options: L5XOptions): string {
  const { routineName, ...rest } = options;
  return writeProgramL5X([{ kind: "sfc", name: routineName, graph, positions }], tags, rest);
}

interface Counters {
  tagLines: TagLines[];
  /** Action operands are numbered across the whole program. */
  actionNo: number;
  reservedActions: ReadonlySet<number>;
  controllerElements: ReadonlySet<string>;
  describe: boolean;
  nameComments: boolean;
  hide: boolean;
}

function sfcRoutine(
  name: string,
  graph: Graph,
  positions: L5XPositions,
  c: Counters,
  hidden: ReadonlySet<string> = new Set(),
): string[] {
  const { tagLines, describe, nameComments, hide } = c;
  const hideAttr = hide ? "true" : "false";
  const withDesc = describe && (hide || !nameComments);
  const routine: string[] = [
    `<Routine Name="${name}" Type="SFC">`,
    '<SFCContent SheetSize="Letter - 8.5 x 11 in" SheetOrientation="Landscape" StepName="Step" TransitionName="Tran" ActionName="Action" StopName="Stop">',
  ];

  const ids = new Map<string, number>();
  let nextId = 0;
  const allocate = (key: string): number => {
    if (ids.has(key)) throw new Error(`L5X: duplicate graph id ${key}`);
    const id = nextId++;
    ids.set(key, id);
    return id;
  };
  const pos = (id: string) => {
    const p = positions.nodes.get(id);
    if (!p) throw new Error(`L5X: no position for ${id}`);
    return p;
  };

  for (const s of graph.steps) {
    const op = operand("Step", s.operand);
    const sid = allocate(s.id);
    const { x, y } = pos(s.id);
    // Studio draws a tag description as a box over the action box and ignores HideDesc
    // (tp01 import, 2026-11-26): with name comments, the name lives only in the comment.
    const ctl = c.controllerElements.has(s.name.toLowerCase());
    tagLines.push(atController(sfcStepTag(op, s.presetMs, withDesc ? stepDescription(s) : undefined), ctl));
    const head =
      `<Step ID="${sid}" X="${x}" Y="${y}" Operand="${op}" HideDesc="${hideAttr}" DescX="${x + 40}" DescY="${y - 20}" DescWidth="0" ` +
      `InitialStep="${s.initial ? "true" : "false"}" PresetUsesExpr="false" LimitHighUsesExpr="false" LimitLowUsesExpr="false" ShowActions="true"`;
    // The name comment is the first line of the first action, whatever its qualifier; a step
    // without actions gets an N action holding only the comment.
    const actions = s.actions.map((a) => ({ qualifier: a.qualifier, timeMs: a.timeMs, lines: a.lines }));
    if (nameComments) {
      const comment = stepNameComment(s.name, s.description);
      if (actions[0]) actions[0] = { ...actions[0], lines: [comment, ...actions[0].lines] };
      else actions.push({ qualifier: "N", timeMs: undefined, lines: [comment] });
    }
    if (actions.length === 0) {
      routine.push(head + "/>");
      continue;
    }
    routine.push(head + ">");
    // One <Action> per action in source order, each ID right after the previous one (L5X_GUIDE §6.3).
    for (const a of actions) {
      while (c.reservedActions.has(c.actionNo)) c.actionNo++;
      const aop = operand("Action", c.actionNo++);
      tagLines.push(atController(sfcActionTag(aop, a.timeMs ?? 0), ctl));
      routine.push(
        `<Action ID="${nextId++}" Operand="${aop}" Qualifier="${QUALIFIER_NAMES[a.qualifier]}" IsBoolean="false" PresetUsesExpr="false">`,
        "<Body>",
        ...stLines(a.lines),
        "</Body>",
        "</Action>",
      );
    }
    routine.push("</Step>");
  }

  for (const t of graph.transitions) {
    const op = operand("Tran", t.operand);
    const tid = allocate(t.id);
    const { x, y } = pos(t.id);
    // No description box for transitions either: it covers the condition text (tp01 import).
    tagLines.push(atController(boolTag(op, withDesc ? t.name : undefined), !t.auto && c.controllerElements.has(t.name.toLowerCase())));
    routine.push(
      `<Transition ID="${tid}" X="${x}" Y="${y}" Operand="${op}" HideDesc="${hideAttr}" DescX="${x + 60}" DescY="${y - 20}" DescWidth="0">`,
      "<Condition>",
      ...stLines(wrapCondition(t.condition)),
      "</Condition>",
      "</Transition>",
    );
  }

  for (const b of graph.branches) {
    const bid = allocate(b.id);
    const by = positions.branches.get(b.id);
    if (!by) throw new Error(`L5X: no position for branch ${b.id}`);
    const type = b.type === "selection" ? "Selection" : "Simultaneous";
    const flow = b.flow === "diverge" ? "Diverge" : "Converge";
    const priority = b.type === "selection" && b.flow === "diverge" ? ' Priority="Default"' : "";
    routine.push(`<Branch ID="${bid}" Y="${by.y}" BranchType="${type}" BranchFlow="${flow}"${priority}>`);
    for (const leg of b.legs) routine.push(`<Leg ID="${allocate(leg.id)}"/>`);
    routine.push("</Branch>");
  }

  const links = graph.links.map((l) => {
    const from = ids.get(l.from);
    const to = ids.get(l.to);
    if (from === undefined || to === undefined) throw new Error(`L5X: link ${l.from} -> ${l.to} refers to an unknown id`);
    return [from, to, !hidden.has(`${l.from}-${l.to}`)] as const;
  });
  links.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // Show="false": a hidden wire; Studio draws connector labels at both ends (tp05 import)
  for (const [a, b, show] of links) routine.push(`<DirectedLink FromID="${a}" ToID="${b}" Show="${show}"/>`);
  routine.push("</SFCContent>", "</Routine>");
  return routine;
}

/**
 * Ladder routine (L5X_GUIDE §5, VERIFIED by Test_Basic): rungs numbered from 0, `<Comment>` before
 * `<Text>`. A routine with no rung gets one `NOP();` rung, as Studio makes a new routine.
 */
function rllRoutine(name: string, rungs: Array<{ text: string; comment?: string }>): string[] {
  const out = [`<Routine Name="${name}" Type="RLL">`, "<RLLContent>"];
  const list = rungs.length ? rungs : [{ text: "NOP();" }];
  list.forEach((r, i) => {
    out.push(`<Rung Number="${i}" Type="N">`);
    // line breaks inside the comment use CRLF, like the rest of the file
    if (r.comment) out.push("<Comment>", cdata(r.comment.replace(/\r\n|\r|\n/g, "\r\n")), "</Comment>");
    out.push("<Text>", cdata(r.text), "</Text>", "</Rung>");
  });
  out.push("</RLLContent>", "</Routine>");
  return out;
}

/** ST routine (format of the ST of SFC actions). VERIFIED by a Studio import of test pack tp08 (2026-11-30). */
function stRoutine(name: string, lines: string[]): string[] {
  return [`<Routine Name="${name}" Type="ST">`, ...stLines(lines.length ? lines : [""]), "</Routine>"];
}

/** A program with one or more routines (SPEC §4.5, §8.1). Routines are written in the given order. */
export function writeProgramL5X(routines: L5XRoutine[], tags: TagInfo[], options: L5XProgramOptions): string {
  const { programName } = options;
  const revision = options.softwareRevision ?? "32.01";
  const controller = options.controllerName ?? "QuickSFC";
  if (routines.length === 0) throw new Error("L5X: a program needs at least one routine");
  const main = options.mainRoutineName ?? routines[0]!.name;
  assertName(programName, "program");
  const routineKeys = new Set<string>();
  for (const r of routines) {
    assertName(r.name, "routine");
    const k = r.name.toLowerCase();
    if (routineKeys.has(k)) throw new Error(`L5X: duplicate routine name ${r.name}`);
    routineKeys.add(k);
  }
  const outside = new Set((options.outsideRoutines ?? []).map((n) => n.toLowerCase()));
  if (!routineKeys.has(main.toLowerCase()) && !outside.has(main.toLowerCase())) throw new Error(`L5X: main routine ${main} is not in the program`);

  const counters: Counters = {
    tagLines: [],
    actionNo: 0,
    reservedActions: options.reservedActions ?? new Set(),
    controllerElements: options.controllerElements ?? new Set(),
    describe: options.describeElements ?? true,
    nameComments: options.nameComments ?? true,
    hide: options.hideDescriptions ?? options.nameComments ?? true,
  };
  const routineLines = routines.flatMap((r) =>
    r.kind === "sfc"
      ? sfcRoutine(r.name, r.graph, r.positions, counters, r.hiddenLinks)
      : r.kind === "ladder"
        ? rllRoutine(r.name, r.rungs)
        : stRoutine(r.name, r.lines),
  );
  const tagLines = counters.tagLines;

  const aois = options.aois ?? [];
  const table = typeTable(programTypes({ types: options.types ?? [], aois: aois.map((a) => a.decl) }));
  const date = options.exportDate ?? new Date();
  const aoiLines = aois.flatMap((a) => {
    assertName(a.decl.name.text, "Add-On Instruction");
    const rl = a.routines.flatMap((r) => (r.kind === "ladder" ? rllRoutine(r.name, r.rungs) : stRoutine(r.name, r.lines)));
    return aoiDefinitionLines(table, a.decl, rl, date, revision);
  });
  // structure types the tags and the instructions use; an instruction isn't a `<DataType>`
  const typeNames = [
    ...tags.filter((t) => t.udt !== undefined).map((t) => t.udt!),
    ...aois.flatMap((a) => a.decl.params.filter((p) => p.udt !== undefined).map((p) => p.udt!)),
  ];
  for (const t of tags) tagLines.push(atController(userTag(t, table), t.scope === "controller"));
  const seen = new Set<string>();
  for (const t of tagLines) {
    const k = t.name.toLowerCase();
    if (seen.has(k)) throw new Error(`L5X: duplicate tag name ${t.name} (names are case-insensitive)`);
    seen.add(k);
  }
  tagLines.sort((a, b) => {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });

  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="${esc(revision)}" TargetName="${programName}" TargetType="Program" ContainsContext="true" ` +
      `ExportDate="${exportDate(date)}" ExportOptions="${EXPORT_OPTIONS}">`,
    `<Controller Use="Context" Name="${esc(controller)}">`,
    '<DataTypes Use="Context">',
    ...dataTypeLines(table, typeNames),
    "</DataTypes>",
    '<Modules Use="Context">',
    ...moduleLines(tags, options.modules),
    "</Modules>",
    ...(aoiLines.length ? ['<AddOnInstructionDefinitions Use="Context">', ...aoiLines, "</AddOnInstructionDefinitions>"] : []),
    '<Tags Use="Context">',
    ...tagLines.filter((t) => t.controller).flatMap((t) => t.lines),
    "</Tags>",
    '<Programs Use="Context">',
    // Studio refuses a MainRoutineName that is not a routine of the file ("Failed to set the
    // 'MainRoutineName' property", STATION2 import 2026-11-27): an outside main (`uses X (main)`)
    // is left out, and the program is imported without a main routine
    `<Program Use="Target" Name="${programName}" TestEdits="false"${routineKeys.has(main.toLowerCase()) ? ` MainRoutineName="${main}"` : ""} Disabled="false" UseAsFolder="false">`,
    ...description(options.programDescription),
    "<Tags>",
    ...tagLines.filter((t) => !t.controller).flatMap((t) => t.lines),
    "</Tags>",
    "<Routines>",
    ...routineLines,
    "</Routines>",
    "</Program>",
    "</Programs>",
    "</Controller>",
    "</RSLogix5000Content>",
  ];
  return "\uFEFF" + lines.join("\r\n");
}

/** Self-check of an L5X text (SFC structure, operands, BOM and CRLF). [] = OK. */
export function checkL5X(xml: string): string[] {
  const problems: string[] = [];
  if (!xml.startsWith("﻿")) problems.push("file does not start with a UTF-8 BOM");
  if (!xml.includes("\r\n")) problems.push("file has no CRLF line endings");
  else if (/(^|[^\r])\n/.test(xml)) problems.push("file has line endings that are not CRLF");

  let root: XmlElement;
  try {
    root = parseXml(xml);
  } catch (e) {
    if (e instanceof XmlError) return [...problems, `XML error: ${e.message}`];
    throw e;
  }

  const tagNames = new Set<string>();
  for (const t of descendants(root, "Tag")) {
    const name = t.attrs["Name"] ?? "";
    const k = name.toLowerCase();
    if (tagNames.has(k)) problems.push(`duplicate tag ${name}`);
    tagNames.add(k);
  }

  const routineNames = new Set<string>();
  for (const r of descendants(root, "Routine")) routineNames.add((r.attrs["Name"] ?? "").toLowerCase());
  for (const p of descendants(root, "Program")) {
    const main = p.attrs["MainRoutineName"];
    if (main !== undefined && !routineNames.has(main.toLowerCase())) problems.push(`MainRoutineName ${main} has no routine`);
  }

  // every JSR in ST must name a routine of the file
  for (const st of descendants(root, "STContent")) {
    const text = textOf(st).replace(/\(\*[\s\S]*?\*\)|\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
    for (const m of text.matchAll(/\bJSR\s*\(\s*([A-Za-z_]\w*)/gi)) {
      if (!routineNames.has(m[1]!.toLowerCase())) problems.push(`JSR to ${m[1]} has no routine`);
    }
  }

  for (const sfc of descendants(root, "SFCContent")) {
    const kinds = new Map<string, string>();
    for (const el of descendants(sfc)) {
      const id = el.attrs["ID"];
      if (id === undefined) continue;
      if (kinds.has(id)) problems.push(`SFC duplicate ID ${id}`);
      kinds.set(id, el.name);
    }
    const initial = descendants(sfc, "Step").filter((s) => s.attrs["InitialStep"] === "true");
    if (initial.length !== 1) problems.push(`SFC needs exactly one initial step, found ${initial.length}`);

    const linked = new Set<string>();
    for (const link of descendants(sfc, "DirectedLink")) {
      const a = link.attrs["FromID"] ?? "";
      const b = link.attrs["ToID"] ?? "";
      const ka = kinds.get(a);
      const kb = kinds.get(b);
      if (ka === undefined || kb === undefined) {
        problems.push(`SFC link ${a}->${b} points to an unknown ID`);
        continue;
      }
      linked.add(a);
      linked.add(b);
      if (ka === kb && (ka === "Step" || ka === "Transition")) problems.push(`SFC link ${a}->${b} joins two ${ka}s`);
    }
    for (const [id, kind] of kinds) {
      if ((kind === "Step" || kind === "Transition" || kind === "Branch" || kind === "Leg") && !linked.has(id)) {
        problems.push(`SFC ${kind} ${id} is not linked`);
      }
    }
    for (const el of descendants(sfc)) {
      if (el.name !== "Step" && el.name !== "Action" && el.name !== "Transition") continue;
      const op = el.attrs["Operand"];
      if (op === undefined) problems.push(`SFC ${el.name} ${el.attrs["ID"] ?? "?"} has no Operand`);
      else if (!tagNames.has(op.toLowerCase())) problems.push(`SFC ${el.name} operand ${op} has no matching tag`);
    }
  }
  return problems;
}
