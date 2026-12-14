/**
 * Add-On Instruction definitions in the L5X (Phase 6b): `<AddOnInstructionDefinition>` in the
 * export's context, in the shape Studio writes (testpack/tp17_aoi_gemma.L5X, LogixLibraries):
 *  - `<Parameters>`: EnableIn and EnableOut (system parameters, hidden), then each Input and
 *    Output parameter with its default data (L5K and Decorated), each InOut parameter as a
 *    reference (`Required="true"`, no data);
 *  - `<LocalTags>`: each local tag with its default data;
 *  - `<Routines>`: `Logic` and the others, as the program's routines.
 * UNVERIFIED as a whole by a Studio import of a qSFC export (test pack tp23).
 */
import { type AoiDecl, type AoiParam, key } from "../model/ast.js";
import { shapeOf, type Shape, type TypeTable } from "../model/structs.js";
import { ATOMIC_TYPES, isFloat } from "../model/types.js";
import { description } from "./encode.js";
import { cdata } from "./encode.js";
import { decoratedOf, l5kOf } from "./structs.js";

const ATOMIC = new Set(ATOMIC_TYPES);

const radixAttr = (s: Shape): string =>
  s.dims === undefined && !ATOMIC.has(s.type) ? "" : isFloat(s.type) ? ' Radix="Float"' : ATOMIC.has(s.type) ? ' Radix="Decimal"' : "";

const typeAttrs = (s: Shape): string => `DataType="${s.udt ?? s.type}"${s.dims !== undefined ? ` Dimensions="${s.dims}"` : ""}`;

/** `<DefaultData>` in both formats: what a new instance holds. */
function defaultData(table: TypeTable, p: AoiParam, s: Shape): string[] {
  const v = p.initialText ?? p.initial;
  const values = new Map(v !== undefined ? [["", v]] : []);
  const l5k = l5kOf(table, s, values, "");
  return [
    ...(l5k !== undefined ? ['<DefaultData Format="L5K">', cdata(l5k.replace(/]]>/g, "]]$3E")), "</DefaultData>"] : []),
    '<DefaultData Format="Decorated">',
    ...decoratedOf(table, s, values),
    "</DefaultData>",
  ];
}

const SYSTEM = [
  ["EnableIn", "Input", "Enable Input - System Defined Parameter"],
  ["EnableOut", "Output", "Enable Output - System Defined Parameter"],
] as const;

function parameterLines(table: TypeTable, p: AoiParam): string[] {
  const s = shapeOf(p);
  if (!s) return [];
  if (p.usage === "inout") {
    // a MESSAGE or a MODULE has no Constant attribute (LogixLibraries)
    const constant = s.type === "MESSAGE" || s.type === "MODULE" ? "" : ' Constant="false"';
    const head = `<Parameter Name="${p.name.text}" TagType="Base" ${typeAttrs(s)} Usage="InOut"${radixAttr(s)} Required="true" Visible="true"${constant}`;
    return p.description ? [`${head}>`, ...description(p.description), "</Parameter>"] : [`${head}/>`];
  }
  const usage = p.usage === "in" ? "Input" : "Output";
  const access = p.usage === "in" ? "Read/Write" : "Read Only";
  if (p.alias !== undefined) {
    // as Studio writes one (LogixLibraries): no DataType, no default data (it has none of its own)
    const head = `<Parameter Name="${p.name.text}" TagType="Alias" Usage="${usage}"${radixAttr(s) || ' Radix="Decimal"'} AliasFor="${p.alias}" Required="${p.required ? "true" : "false"}" Visible="true" ExternalAccess="${access}"`;
    return p.description ? [`${head}>`, ...description(p.description), "</Parameter>"] : [`${head}/>`];
  }
  return [
    `<Parameter Name="${p.name.text}" TagType="Base" ${typeAttrs(s)} Usage="${usage}"${radixAttr(s)} Required="${p.required ? "true" : "false"}" Visible="true" ExternalAccess="${access}">`,
    ...description(p.description),
    ...defaultData(table, p, s),
    "</Parameter>",
  ];
}

function localLines(table: TypeTable, p: AoiParam): string[] {
  const s = shapeOf(p);
  if (!s) return [];
  return [
    `<LocalTag Name="${p.name.text}" ${typeAttrs(s)}${radixAttr(s)} ExternalAccess="None">`,
    ...description(p.description),
    ...defaultData(table, p, s),
    "</LocalTag>",
  ];
}

/** Types and instructions an instruction's parameters and local tags use (its `<Dependencies>`). */
export function aoiDependencies(table: TypeTable, aoi: AoiDecl): Array<{ name: string; aoi: boolean }> {
  const out = new Map<string, { name: string; aoi: boolean }>();
  for (const p of aoi.params) {
    if (p.type !== "STRUCT" || p.udt === undefined || out.has(key(p.udt))) continue;
    const t = table.get(key(p.udt));
    out.set(key(p.udt), { name: t?.name.text ?? p.udt, aoi: t?.aoi !== undefined });
  }
  return [...out.values()];
}

const isoDate = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, ".000Z");

/** One `<AddOnInstructionDefinition>`; `routines` are its routines' lines, already written. */
export function aoiDefinitionLines(table: TypeTable, aoi: AoiDecl, routines: string[], date: Date, softwareRevision: string): string[] {
  const when = isoDate(date);
  const deps = aoiDependencies(table, aoi);
  const locals = aoi.params.filter((p) => p.usage === "local");
  return [
    `<AddOnInstructionDefinition Use="Context" Name="${aoi.name.text}" Revision="${aoi.revision}" ExecutePrescan="false" ExecutePostscan="false" ExecuteEnableInFalse="false" ` +
      `CreatedDate="${when}" CreatedBy="qSFC" EditedDate="${when}" EditedBy="qSFC" SoftwareRevision="v${softwareRevision}">`,
    ...description(aoi.description),
    "<Parameters>",
    ...SYSTEM.flatMap(([name, usage, desc]) => [
      `<Parameter Name="${name}" TagType="Base" DataType="BOOL" Usage="${usage}" Radix="Decimal" Required="false" Visible="false" ExternalAccess="Read Only">`,
      ...description(desc),
      "</Parameter>",
    ]),
    ...aoi.params.filter((p) => p.usage !== "local").flatMap((p) => parameterLines(table, p)),
    "</Parameters>",
    ...(locals.length ? ["<LocalTags>", ...locals.flatMap((p) => localLines(table, p)), "</LocalTags>"] : []),
    "<Routines>",
    ...routines,
    "</Routines>",
    ...(deps.length
      ? ["<Dependencies>", ...deps.map((d) => `<Dependency Type="${d.aoi ? "AddOnInstructionDefinition" : "DataType"}" Name="${d.name}"/>`), "</Dependencies>"]
      : []),
    "</AddOnInstructionDefinition>",
  ];
}
