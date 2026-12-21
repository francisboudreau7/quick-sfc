/**
 * The chart as a graph, produced by lowering (src/lower) from a *valid* Chart.
 * It is shaped like Studio 5000's SFCContent: steps, transitions, branches with legs,
 * and directed links between them, so the L5X writer only has to serialize it.
 *
 * Link patterns (verified, L5X_GUIDE §6.3):
 *   plain:               Step -> Transition, Transition -> Step
 *   selection diverge:   Step -> Branch, Leg -> first Transition of the leg
 *   selection converge:  last Transition of each leg -> Leg, Branch -> next Step
 *   parallel diverge:    Transition -> Branch, Leg -> first Step of the leg
 *   parallel converge:   last Step of each leg -> Leg, Branch -> next Transition
 */
import type { ActionNode, BranchNode, Qualifier, StepNode, TransitionNode, TagType } from "./ast.js";
import type { Span } from "./diagnostics.js";

/** Graph ids: "s0".."sN" steps, "t0".. transitions, "b0".. branches, "b3.0" legs. */
export type GraphId = string;

export interface GStep {
  id: GraphId;
  /** 0-based index in file order across the program. */
  index: number;
  /** Operand number: Step_000... (SPEC §8.2), `index` unless the name pins it (`s3` -> Step_003). */
  operand: number;
  name: string;
  initial: boolean;
  presetMs: number;
  description?: string;
  /** The step's actions in source order (SPEC §4.3); empty = no action. */
  actions: GAction[];
  node: StepNode;
}

/** One action of a step. */
export interface GAction {
  qualifier: Qualifier;
  /** L and D: the action time in milliseconds (the PRE of the action tag). */
  timeMs?: number;
  /** Dedented ST lines, sugar expanded (SPEC §4.3). Raw otherwise (not rewritten). */
  lines: string[];
  /**
   * Operand number (Action_000...) as the L5X writer gives it with its default name comments:
   * numbered across the program in step order, and a step without actions still takes one.
   */
  index: number;
  node: ActionNode;
}

export interface GTransition {
  id: GraphId;
  /** 0-based index in file order across the program. */
  index: number;
  /** Operand number: Tran_000... (SPEC §8.2), `index` unless the name pins it (`t3` -> Tran_003). */
  operand: number;
  name: string;
  auto: boolean;
  /** Raw condition (not rewritten; `after 5s` kept as written). */
  condition: string;
  /** The step an `after` term of the condition refers to (SPEC §4.4); set when the condition has one. */
  afterStep?: string;
  /** `-- else`: `condition` is NOT (the other legs' conditions), written out by lowering. */
  else?: boolean;
  node: TransitionNode;
}

export interface GLeg {
  id: GraphId;
}

export interface GBranch {
  id: GraphId;
  type: "selection" | "simultaneous";
  flow: "diverge" | "converge";
  legs: GLeg[];
  /**
   * The select/parallel block this branch comes from. Absent for an automatic
   * selection convergence (SPEC §6.4), which has `target` instead.
   */
  node?: BranchNode;
  /** For automatic convergences: the step it feeds. */
  target?: GraphId;
  /**
   * For converge branches: the transition feeding each leg, same order as `legs`
   * (selection), or the step feeding each leg (simultaneous). Used by the layout to
   * know which legs are jumps.
   */
  sources?: GraphId[];
}

export interface GLink {
  from: GraphId;
  to: GraphId;
}

export interface Graph {
  /** File order. */
  steps: GStep[];
  /** File order. */
  transitions: GTransition[];
  /** Diverge before its converge; otherwise in order of first appearance in the file. */
  branches: GBranch[];
  links: GLink[];
}

/** A program tag found or declared in the chart (src/tags). */
export interface TagInfo {
  /** First spelling seen (declaration first, else first use). */
  name: string;
  type: TagType;
  /** true when the type comes from a `tag` line. */
  declared: boolean;
  description?: string;
  /** `io` block (SPEC §7.6): the I/O address; the tag is exported as an alias tag. */
  address?: string;
  /** Initial value from the `tag` line (SPEC §7.4): BOOL 0/1, DINT, REAL, TIMER preset in ms. */
  initial?: number;
  /** A STRING's initial value (Phase 6a-2). */
  initialText?: string;
  /** An array (Phase 6a-3): its number of elements; `type` is the element's. */
  dims?: number;
  /** An array's element values that aren't 0. */
  elements?: Array<{ index: number; value: number | string }>;
  /** A structure tag (Phase 6a-4, type STRUCT): its type's name. */
  udt?: string;
  /** A structure's (or an array of structures') values that aren't 0, by member path: `speed`, `[0].name`. */
  values?: Array<{ path: string; value: number | string }>;
  /** Declared in the `controller` block (SPEC §7.7): exported as a controller tag. */
  scope?: "controller";
  /** Every place the tag is used in ST (not the declaration). */
  uses: Span[];
  /** The uses that write it (6e: left of `:=`, a coil, a timer's or a counter's instance, a box's destination); the others read it. */
  writes?: Span[];
  /** Those of `writes` that read it too: given to an Add-On Instruction's `inout` parameter that its logic writes. */
  readWrites?: Span[];
  /** Where it is declared (6e): its `tag` line or its `io` line; absent when it is created from its uses. */
  declaredAt?: { span: Span; by: "tag" | "io" };
}
