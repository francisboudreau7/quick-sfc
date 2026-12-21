/**
 * I/O modules (Phase 6d): the `module` lines' cards, what each catalog number holds, and the
 * checks of the `io` points' addresses against them. The cards are those of the local chassis
 * (`Local:1:I.Data.0`); a card qSFC doesn't know is accepted unchecked.
 */
import { key, type IoEntry, type ModuleDecl, type ProgramNode } from "./ast.js";
import { error, warning, type Diagnostic } from "./diagnostics.js";

/** What a card holds: its input and output points (0 when it has none), discrete or analog. */
export interface Card {
  inputs: number;
  outputs: number;
  analog?: true;
  what: string;
}

/**
 * Cards whose points qSFC checks (Rockwell's catalogs: 1769 Compact I/O, 5069 Compact 5000 I/O,
 * 1756 ControlLogix). Analog cards: their channels (`I.Ch0Data`), their direction only.
 */
export const CARDS: Readonly<Record<string, Card>> = {
  "1769-IA8I": { inputs: 8, outputs: 0, what: "8 AC inputs" },
  "1769-IA16": { inputs: 16, outputs: 0, what: "16 AC inputs" },
  "1769-IQ16": { inputs: 16, outputs: 0, what: "16 DC inputs" },
  "1769-IQ16F": { inputs: 16, outputs: 0, what: "16 fast DC inputs" },
  "1769-IQ32": { inputs: 32, outputs: 0, what: "32 DC inputs" },
  "1769-IQ6XOW4": { inputs: 6, outputs: 4, what: "6 DC inputs, 4 relay outputs" },
  "1769-OA8": { inputs: 0, outputs: 8, what: "8 AC outputs" },
  "1769-OA16": { inputs: 0, outputs: 16, what: "16 AC outputs" },
  "1769-OB8": { inputs: 0, outputs: 8, what: "8 DC outputs" },
  "1769-OB16": { inputs: 0, outputs: 16, what: "16 DC outputs" },
  "1769-OB32": { inputs: 0, outputs: 32, what: "32 DC outputs" },
  "1769-OV16": { inputs: 0, outputs: 16, what: "16 DC sink outputs" },
  "1769-OW8": { inputs: 0, outputs: 8, what: "8 relay outputs" },
  "1769-OW16": { inputs: 0, outputs: 16, what: "16 relay outputs" },
  "1769-IF4": { inputs: 4, outputs: 0, analog: true, what: "4 analog inputs" },
  "1769-IF8": { inputs: 8, outputs: 0, analog: true, what: "8 analog inputs" },
  "1769-OF2": { inputs: 0, outputs: 2, analog: true, what: "2 analog outputs" },
  "1769-OF4": { inputs: 0, outputs: 4, analog: true, what: "4 analog outputs" },
  "1769-OF8V": { inputs: 0, outputs: 8, analog: true, what: "8 analog outputs" },
  "1769-IR6": { inputs: 6, outputs: 0, analog: true, what: "6 RTD inputs" },
  "1769-IT6": { inputs: 6, outputs: 0, analog: true, what: "6 thermocouple inputs" },
  "5069-IB16": { inputs: 16, outputs: 0, what: "16 DC inputs" },
  "5069-OB16": { inputs: 0, outputs: 16, what: "16 DC outputs" },
  "1756-IB16": { inputs: 16, outputs: 0, what: "16 DC inputs" },
  "1756-IB32": { inputs: 32, outputs: 0, what: "32 DC inputs" },
  "1756-OB16E": { inputs: 0, outputs: 16, what: "16 DC outputs" },
  "1756-OB32": { inputs: 0, outputs: 32, what: "32 DC outputs" },
};

/** `Local:1:I.Data.3` → its slot, its direction and, for a `.Data.n` bit, the bit. */
export function localAddress(address: string): { slot: number; dir: "I" | "O" | "C"; bit?: number } | undefined {
  const m = /^Local:(\d+):([IOC])\b(.*)$/i.exec(address);
  if (!m) return undefined;
  const bit = /^\.Data\.(\d+)$/i.exec(m[3]!)?.[1];
  const out: { slot: number; dir: "I" | "O" | "C"; bit?: number } = { slot: Number(m[1]), dir: m[2]!.toUpperCase() as "I" | "O" | "C" };
  if (bit !== undefined) out.bit = Number(bit);
  return out;
}

/** The module at an address's slot (`Local:1:…` → the `module … slot 1`). */
export function moduleAt(modules: readonly ModuleDecl[] | undefined, address: string): ModuleDecl | undefined {
  const a = localAddress(address);
  return a ? modules?.find((m) => m.slot === a.slot) : undefined;
}

/**
 * The `module` lines and the `io` points against them (6d): two modules with a name or a slot
 * (E427); a point on a card that has no such point (E428: an output on an input card, a bit past
 * its points); a point at a slot no `module` line declares, once there are some (W406: the
 * project may have the card, qSFC can't tell).
 */
export function checkModules(program: Pick<ProgramNode, "modules" | "io">): Diagnostic[] {
  const out: Diagnostic[] = [];
  const modules = program.modules ?? [];
  const byName = new Map<string, ModuleDecl>();
  const bySlot = new Map<number, ModuleDecl>();
  for (const m of modules) {
    const n = byName.get(key(m.name.text));
    const s = bySlot.get(m.slot);
    if (n) out.push(error("E427", m.name.span, `module \`${m.name.text}\` is already declared (line ${n.span.line})`, "give each module its own name"));
    else byName.set(key(m.name.text), m);
    if (s) out.push(error("E427", m.slotSpan, `slot ${m.slot} already holds \`${s.name.text}\` (line ${s.span.line})`, "one module per slot"));
    else bySlot.set(m.slot, m);
    // a ControlLogix controller sits in any slot of its chassis: only the CompactLogix families keep slot 0 for it
    if (m.slot === 0 && /^(1769|5069)-/.test(m.catalog.text)) out.push(error("E427", m.slotSpan, "slot 0 is a CompactLogix controller's: its I/O cards start at slot 1", "the first card is in slot 1"));
  }
  if (!modules.length) return out;
  for (const e of program.io ?? []) out.push(...checkPoint(e, bySlot));
  return out;
}

function checkPoint(e: IoEntry, bySlot: ReadonlyMap<number, ModuleDecl>): Diagnostic[] {
  const a = localAddress(e.address.text);
  if (!a) return [];
  const m = bySlot.get(a.slot);
  if (!m) {
    const slots = [...bySlot.keys()].sort((x, y) => x - y).join(", ");
    return [warning("W406", e.address.span, `no \`module\` line for slot ${a.slot} (the modules are in slot${bySlot.size > 1 ? "s" : ""} ${slots})`, `add \`module Name  CATALOG  slot ${a.slot}\`, or check the address`)];
  }
  const card = CARDS[m.catalog.text];
  if (!card || a.dir === "C") return [];
  const has = a.dir === "I" ? card.inputs : card.outputs;
  const what = `\`${m.name.text}\` (${m.catalog.text}, ${card.what})`;
  if (has === 0) {
    return [error("E428", e.address.span, `${what} has no ${a.dir === "I" ? "inputs" : "outputs"}: \`${e.address.text}\``, `use \`Local:${a.slot}:${a.dir === "I" ? "O" : "I"}…\`, or the slot of the right card`)];
  }
  if (a.bit !== undefined && !card.analog && a.bit >= has) {
    return [error("E428", e.address.span, `${what} has points 0 to ${has - 1}: \`${e.address.text}\` is past them`, `a bit from 0 to ${has - 1}`)];
  }
  return [];
}

/** The cards a Program export refers to, for the user to create in the project if missing: `Discrete_IO (1769-IQ16, slot 1)`. */
export function cardsNeeded(modules: readonly ModuleDecl[] | undefined): string {
  return (modules ?? []).map((m) => `${m.name.text} (${m.catalog.text}, slot ${m.slot})`).join(", ");
}
