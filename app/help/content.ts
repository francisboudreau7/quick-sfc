/**
 * Help → Learning qSFC and Reference (Phase 4d+, mockup docs/mockups/help): example-first pages.
 * Text is short; backticks mark code. Every example compiles without problems unless `broken`
 * (test/app/help.test.ts).
 */

export interface Lesson {
  id: string;
  title: string;
  /** One or two sentences. */
  lead: string;
  example: string;
  /** Three or four "code → meaning" lines under the playground. */
  summary: Array<[string, string]>;
  tries: Array<{ prompt: string; solution?: string }>;
  /** The example has problems on purpose (lesson "Reading the problems"). */
  broken?: boolean;
  /**
   * A walkthrough (the whole plant): the page reads a long example part by part, each section
   * with its text and an excerpt of the example, instead of a playground.
   */
  sections?: Array<{ title: string; text: string[]; code?: string }>;
  /** The Examples menu entry the walkthrough explains (the button opens it in the editor). */
  exampleId?: string;
}

export interface RefEntry {
  id: string;
  group: string;
  title: string;
  /** One sentence under the title: what it is, what it is for. */
  description: string;
  /** The form, as code. */
  syntax: string;
  example?: string;
  /** At most five short rules. */
  rules: string[];
  /** Problem codes this feature can give (Reference → Problems). */
  problems: string[];
  /** Other entries (ids). */
  see: string[];
}

import { PLANT_LESSON } from "./plant.js";

const L = (...lines: string[]): string => `${lines.join("\n")}\n`;

// ---- Learning ----------------------------------------------------------------------------------

export const LESSONS: readonly Lesson[] = [
  {
    id: "steps",
    title: "Steps and transitions",
    lead: "A chart is steps joined by transitions. A transition (`--`) holds the condition to move on; `init` is the step active at start.",
    example: L("init idle", "-- start_btn", "step running", "-- stop_btn -> idle"),
    summary: [
      ["init idle", "the initial step"],
      ["step running", "a step"],
      ["-- start_btn", "a transition and its condition"],
      ["-> idle", "jump back to a step"],
    ],
    tries: [
      { prompt: "Add a step `cleaning` after `running`, left when `clean_done` is on.", solution: L("init idle", "-- start_btn", "step running", "-- stop_btn", "step cleaning", "-- clean_done -> idle") },
      { prompt: "Name the first transition `go`.", solution: L("-- go: start_btn") },
    ],
  },
  {
    id: "actions",
    title: "Actions: driving outputs",
    lead: "Lines under a step are its action: they run while the step is active.",
    example: L("init idle", "-- start_btn", "step filling", "  on valve, pump", "  speed := 1500;", "-- level_high", "step full", "  set done_lamp", "-- ack_btn", "step reset_lamp", "  reset done_lamp", "-- TRUE -> idle"),
    summary: [
      ["on valve, pump", "on while the step is active"],
      ["set done_lamp", "stays on after the step"],
      ["reset done_lamp", "turns it off"],
      ["speed := 1500;", "any ST statement"],
    ],
    tries: [
      { prompt: "Also run `mixer` while filling.", solution: L("  on valve, pump, mixer") },
      { prompt: "Write `on valve` as plain ST.", solution: L("  valve [:=] 1;   // [:=]: back to 0 when the step ends") },
    ],
  },
  {
    id: "time",
    title: "Time",
    lead: "Every step has its own timer. Give it a preset; `.done` turns on when it runs out.",
    example: L("init idle", "-- start_btn", "step fill 5s", "  on valve", "-- fill.done", "step drain", "  on drain_valve", "-- after 3s -> idle"),
    summary: [
      ["step fill 5s", "preset: 5 s (ms s m h, `1m30s`)"],
      ["fill.done", "the preset has elapsed (`fill.time`: ms active)"],
      ["-- after 3s", "the step above has been active 3 s"],
    ],
    tries: [
      { prompt: "Make filling last 2 minutes.", solution: L("step fill 2m") },
      { prompt: "Stop filling early when `level_high` is on.", solution: L("-- fill.done OR level_high") },
      { prompt: "Light `busy_lamp` while filling or draining.", solution: L("step fill 5s", "  on valve, busy_lamp", "-- fill.done", "step drain", "  on drain_valve, busy_lamp") },
    ],
  },
  {
    id: "select",
    title: "Choosing a path",
    lead: "After a step, `select` offers several transitions. The first true one wins and only its leg runs.",
    example: L("init wait", "-- part_present", "step measure 1s", "select", "  -- measure.done AND big", "  step push_big", "    on pusher_big", "  -- big_out -> wait", "|", "  -- measure.done AND NOT big", "  step push_small", "    on pusher_small", "  -- small_out -> wait", "end"),
    summary: [
      ["select", "opens the choice, after a step"],
      ["|", "separates the legs"],
      ["end", "closes it"],
    ],
    tries: [
      { prompt: "Add a third leg: parts that are `bad` go to `reject`.", solution: L("|", "  -- measure.done AND bad", "  step reject", "    on reject_gate", "  -- reject_out -> wait") },
      { prompt: "Write the second leg's condition as `-- else`: it runs whenever the first one is false.", solution: L("|", "  -- else", "  step push_small") },
      { prompt: "Instead of jumping back, let both legs meet on a step `count` after `end`.", solution: L("  -- big_out", "|", "  ...", "  -- small_out", "end", "step count", "-- TRUE -> wait") },
    ],
  },
  {
    id: "parallel",
    title: "Doing two things at once",
    lead: "`parallel` starts every leg together. The transition after `end` waits until every leg has reached its last step.",
    example: L("init ready", "-- start_btn", "parallel", "  step fill", "    on fill_valve", "  -- level_high", "  step full", "|", "  step mix 10s", "    on mixer", "  -- mix.done", "  step mixed", "end", "-- outlet_ok", "step drain 5s", "  on drain_valve", "-- drain.done -> ready"),
    summary: [
      ["parallel", "opens the block, after a transition"],
      ["step full / step mixed", "each leg ends with a step"],
      ["-- outlet_ok", "fires when every leg is done and the condition is true"],
    ],
    tries: [
      { prompt: "Add a third leg that heats until `temp_ok`.", solution: L("|", "  step heat", "    on heater", "  -- temp_ok", "  step hot") },
    ],
  },
  {
    id: "jumps",
    title: "Jumps and loops",
    lead: "`->` sends the flow to any step of the chart. A step reached by several paths merges them.",
    example: L("init idle", "-- start_btn", "step try 10s", "  on motor", "select", "  -- part_ok", "  step done", "  -- ack_btn -> idle", "|", "  -- try.done AND NOT part_ok AND try.Count < 3", "  step pause 2s", "  -- pause.done -> try", "|", "  -- try.done AND NOT part_ok AND try.Count >= 3", "  step fault", "    on alarm", "  -- reset_btn -> idle", "end"),
    summary: [
      ["-- pause.done -> try", "loop back to retry"],
      ["try.Count", "how many times `try` became active"],
      ["-- reset_btn -> idle", "several jumps may reach one step"],
    ],
    tries: [
      { prompt: "Allow 5 tries instead of 3.", solution: L("  -- try.done AND NOT part_ok AND try.Count < 5", "  -- try.done AND NOT part_ok AND try.Count >= 5") },
    ],
  },
  {
    id: "tags",
    title: "Tags, types and I/O",
    lead: "Every name you use becomes a tag; its type comes from how you use it. `io` and `tag` lines say more.",
    example: L("io", '  start_btn  Local:1:I.Data.0  "Start push button"', '  motor      Local:1:O.Data.0  "Motor contactor"', "end", 'tag target : DINT = 10 "Parts per batch"', "", "init idle", "-- start_btn", "step run", "  on motor", "-- parts >= target", "step done", "  set done_lamp", "-- ack_btn -> idle"),
    summary: [
      ["io … end", "names for I/O points (a bit is BOOL)"],
      ["tag target : DINT = 10", "type, initial value, description"],
      ["parts >= target", "no line needed: `parts` is a number from its use"],
    ],
    tries: [
      { prompt: "Give `parts` a description.", solution: L('tag parts : DINT "Parts counted"') },
      { prompt: "Map `done_lamp` to output bit 1.", solution: L("  done_lamp  Local:1:O.Data.1") },
    ],
  },
  {
    id: "qualifiers",
    title: "Action qualifiers",
    lead: "A line with only a qualifier starts another action of the step: N while active, S stored until R, L limited, D delayed, P once.",
    example: L("init idle", "-- start_btn", "step heat 20s", "  on heater", "  S", "    door_lock := 1;", "  L 5s", "    buzzer [:=] 1;", "  D 2s", "    light [:=] 1;", "  P", "    cycles := cycles + 1;", "-- heat.done", "step done", "  R", "    door_lock := 0;", "-- ack_btn -> idle"),
    summary: [
      ["S / R", "stored: stays after the step, until reset"],
      ["L 5s / D 2s", "limited to 5 s / starts after 2 s"],
      ["P", "once, when the step becomes active"],
    ],
    tries: [
      { prompt: "Count a cycle when `done` is reached instead.", solution: L("step done", "  P", "    cycles := cycles + 1;") },
    ],
  },
  {
    id: "routines",
    title: "Several routines",
    lead: "A file can hold several routines. The first one runs every scan; the others run when called.",
    example: L("st main", "  call modes;", "  call cycle;", "", "sfc modes", "init manual", "  SFR(cycle, wait);", "  SFP(cycle, Pause);", "-- auto_sw", "step automatic", "  SFP(cycle, Execute);", "-- NOT auto_sw -> manual", "", "sfc cycle", "init wait", "-- start_btn", "step run 4s", "  on conveyor", "-- run.done -> wait"),
    summary: [
      ["st main / sfc cycle", "an ST routine, an SFC routine"],
      ["call cycle;", "runs it"],
      ["SFR(cycle, wait);", "resets a chart to a step"],
      ["SFP(cycle, Pause);", "pauses it (`Execute` resumes)"],
    ],
    tries: [
      { prompt: "Light `run_lamp` from `main` while `cycle` is in `run`.", solution: L("st main", "  call modes;", "  call cycle;", "  run_lamp := run.X;") },
    ],
  },
  {
    id: "ladder",
    title: "Ladder: contacts and coils",
    lead: "A `ladder` routine is a list of rungs. On a rung, the conditions come first, the outputs last: left to right is in series.",
    example: L("ladder main", "rung start_btn  NOT stop_btn  ( motor )", "rung motor  ( run_lamp )", "rung fault  (L alarm)", "rung ack_btn  (U alarm)"),
    summary: [
      ["start_btn  NOT stop_btn", "contacts in series: both must be true"],
      ["( motor )", "a coil: on while the rung is true"],
      ["(L alarm) / (U alarm)", "latch and unlatch: it stays on until unlatched"],
      ["AND, OR, NOT", "work as in transitions"],
    ],
    tries: [
      { prompt: "Light `run_lamp` only when `motor` is on and `fault` is off.", solution: L("rung motor  NOT fault  ( run_lamp )") },
      { prompt: "Press Simulate and click the contacts on the drawing: watch the coils turn green." },
    ],
  },
  {
    id: "ladder-branches",
    title: "Ladder: branches",
    lead: "Top to bottom is in parallel: each `|` starts a row of a branch, and the rows of one branch start on the same column. A closing `|` ends a branch that something follows.",
    example: L("ladder main", "rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |", "rung auto", "  | ( conveyor )", "  | part_in  | ( sorter )", "             | ( counter_lamp )"),
    summary: [
      ["| start_btn |", "the first row of a branch, closed: the rung goes on"],
      ["| motor     |", "the second row, its bars under the first's"],
      ["  | ( conveyor )", "a branch of outputs, under the rung"],
      ["| part_in  | ( sorter )", "a branch nested in a row"],
    ],
    tries: [
      { prompt: "Let `jog_btn` run the motor too: add a third row to the first branch.", solution: L("rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |", "     | jog_btn   |") },
      { prompt: "In the editor, type `|` then a name, then Enter: the next row opens under it." },
    ],
  },
  {
    id: "ladder-boxes",
    title: "Ladder: timers, counters and boxes",
    lead: "Boxes are outputs written in `[ ]`: a timer, a counter, a calculation, a call. Their tags are created with the right type.",
    example: L("ladder main", "rung part_in  [TON settle 2s]", "rung settle.DN  [CTU parts 5]", "rung parts.DN  ( box_full )", "rung reset_btn  | [RES parts]", "                | [total := total + parts.ACC]", "rung rising start_btn  [starts := starts + 1]"),
    summary: [
      ["[TON settle 2s]", "a timer: `settle.DN` after 2 s of power"],
      ["[CTU parts 5]", "counts the rising edges: `parts.DN` at 5"],
      ["[RES parts]", "resets a timer or a counter"],
      ["[x := expr]", "a calculation; `rising x` is true for one scan"],
    ],
    tries: [
      { prompt: "Blink `beacon` while `box_full` is on: a 500 ms timer that resets itself.", solution: L("rung box_full  [TON blink 500ms]", "rung box_full  NOT blink.DN  ( beacon )", "rung blink.DN  [RES blink]") },
    ],
  },
  {
    id: "ladder-main",
    title: "Ladder, SFC and ST together",
    lead: "A ladder main routine can run the other routines with `[call name]`: an SFC for the sequence, an ST routine for calculations.",
    example: L("ladder main", "rung | start_btn |  NOT stop_btn  ( run )", "     | run       |", "rung [call cycle]", "rung [call alarms]", "", "sfc cycle", "init wait", "-- run AND NOT fault", "step fill 2s", "  on valve", "-- fill.done -> wait", "", "st alarms", "  fault := level_high AND valve;"),
    summary: [
      ["[call cycle]", "runs the SFC each scan: it waits for `run`"],
      ["[call alarms]", "runs the ST routine"],
      ["run, fault", "tags are shared by every routine"],
    ],
    tries: [{ prompt: "Light `fault_lamp` from the ladder while `fault` is on.", solution: L("rung fault  ( fault_lamp )") }],
  },
  {
    id: "problems",
    title: "Reading the problems",
    lead: "Each mistake is listed with its code, its line and a hint. Fix them one by one; the diagram comes back when there are no errors.",
    example: L("init idle", "-- start_btn", "step fill 5", "  valve [:=] 1", "-- fill.done -> idel"),
    broken: true,
    summary: [
      ["E104", "`5` has no unit"],
      ["E422", "`valve [:=] 1` doesn't end with `;`"],
      ["E303", "`idel` is not a step: did you mean `idle`?"],
    ],
    tries: [{ prompt: "Fix the three problems.", solution: L("init idle", "-- start_btn", "step fill 5s", "  valve [:=] 1;", "-- fill.done -> idle") }],
  },
  PLANT_LESSON,
];

// ---- Reference ---------------------------------------------------------------------------------

export const REFERENCE: readonly RefEntry[] = [
  // Basics
  {
    id: "lines",
    group: "Basics",
    title: "Files and lines",
    description: "A qSFC file is plain text, one element per line; the first word of a line says what it is.",
    syntax: L("program …   uses …   controller … end   io … end   tag …", "sfc name   st name", "init   step   --   select   parallel   |   end", "anything else: an action line"),
    example: L("// A comment line", "init idle        // a step", "-- start_btn     // a transition", "step run", "  on motor       // an action line", "-- stop_btn -> idle"),
    rules: ["One element per line; the first word says what the line is.", "Keywords are case-insensitive.", "Indentation is only for reading."],
    problems: ["E100", "E107"],
    see: ["names", "comments"],
  },
  {
    id: "names",
    group: "Basics",
    title: "Names",
    description: "Steps, transitions, tags and routines are named by the PLC's naming rules.",
    syntax: L("fill   Pump_2   _spare"),
    example: L("init idle", "-- start_btn", "step fill_tank", "-- level_high -> idle"),
    rules: ["Letters, digits and `_`; start with a letter or `_`; at most 40.", "No `__`, no `_` at the end.", "Steps, transitions, tags and routines share one set of names.", "Keywords and `Step_12`-like names are reserved."],
    problems: ["E101", "E102", "E103", "E108", "E309", "E405"],
    see: ["steps", "tags-auto"],
  },
  {
    id: "comments",
    group: "Basics",
    title: "Comments",
    description: "Notes for the reader: `//` to the end of the line, `(* … *)` inside ST.",
    syntax: L("// to the end of the line", "(* inside ST *)"),
    example: L("// the cycle", "init idle", "-- start_btn   // push button", "step run", "  on motor     // kept in the action", "-- stop_btn -> idle"),
    rules: ["Kept in actions and ST routines; dropped elsewhere."],
    problems: [],
    see: ["lines"],
  },
  {
    id: "durations",
    group: "Basics",
    title: "Durations",
    description: "A time with its unit, for step presets, `after`, qualifiers and timers.",
    syntax: L("500ms   5s   2m   1h   1m30s"),
    example: L("init idle", "-- start_btn", "step fill 1m30s", "-- fill.done -> idle"),
    rules: ["A unit is required.", "Up to about 24 days."],
    problems: ["E104", "E105"],
    see: ["steps", "after"],
  },
  // Chart
  {
    id: "steps",
    group: "Chart",
    title: "Steps",
    description: "A step is one state of the sequence: while it is active, its actions run.",
    syntax: L('init name [duration] ["description"]', 'step name [duration] ["description"]'),
    example: L('init idle "Waiting for a part"', "-- start_btn", 'step fill 10s "Fill the tank"', "-- fill.done -> idle"),
    rules: ["One `init` per chart: the step active at start.", "The duration is the step's preset (`fill.done`).", "Two steps in a row need a transition between them."],
    problems: ["E300", "E301", "E202", "E306"],
    see: ["transitions", "members", "actions-st"],
  },
  {
    id: "transitions",
    group: "Chart",
    title: "Transitions",
    description: "A transition moves the chart from the step above to the next when its condition is true.",
    syntax: L("-- condition", "-- name: condition", "-- condition -> step"),
    example: L("init idle", "-- go: start_btn AND NOT fault", "step run", "-- stop_btn -> idle"),
    rules: ["Between two steps; the flow moves on when the step above is active and the condition is true.", "Unnamed ones are `T1`, `T2`… in the diagram.", "`TRUE` moves on at once."],
    problems: ["E203", "E307", "E308", "E201"],
    see: ["conditions", "jumps", "after"],
  },
  {
    id: "conditions",
    group: "Chart",
    title: "Conditions",
    description: "The Boolean expression a transition waits for.",
    syntax: L("a AND NOT b   level > 80   fill.done OR (x XOR y)"),
    example: L("init idle", "-- start_btn AND (auto OR manual_ok)", "step run 5s", "-- run.done OR speed >= 1500 -> idle"),
    rules: ["A Boolean ST expression: `AND` `OR` `XOR` `NOT`, comparisons, step members.", "`=` compares; `:=` is for actions."],
    problems: ["E406", "E407", "E400", "W401"],
    see: ["members", "after"],
  },
  {
    id: "after",
    group: "Chart",
    title: "after",
    description: "Waits for time spent in the step above, without a timer tag.",
    syntax: L("-- after 5s", "-- after 2s AND ok"),
    example: L("init idle", "-- start_btn", "step blink", "  on lamp", "-- after 500ms", "step dark", "-- after 500ms -> blink"),
    rules: ["True when the step above the transition has been active that long.", "Needs no preset on the step.", "Not after the `end` of a `parallel`."],
    problems: ["E416"],
    see: ["members", "durations"],
  },
  {
    id: "jumps",
    group: "Chart",
    title: "Jumps",
    description: "A transition that goes to another step instead of the next line: loops and returns.",
    syntax: L("-- condition -> step"),
    example: L("init idle", "-- start_btn", "step run", "select", "  -- fault -> alarm", "|", "  -- stop_btn AND NOT fault", "  step stopping 2s", "  -- stopping.done", "end", "step park", "-- TRUE -> idle", "", "step alarm", "  on horn", "-- reset_btn -> idle"),
    rules: ["To any step of the same routine.", "Several jumps to one step merge there.", "Inside a branch, a jump ends a `select` leg; never into or out of a `parallel`."],
    problems: ["E303", "E304", "E305", "E220", "W301"],
    see: ["chains", "merge"],
  },
  {
    id: "chains",
    group: "Chart",
    title: "Chains",
    description: "The steps after a jump form a new chain, reached only by a jump.",
    syntax: L("-- x -> a", "step b      // a new chain, reached by a jump"),
    example: L("init idle", "-- start_btn", "step run", "select", "  -- fault -> alarm", "|", "  -- stop_btn AND NOT fault", "  step stopping 2s", "  -- stopping.done", "end", "step park", "-- TRUE -> idle", "", "step alarm", "  on horn", "-- reset_btn -> idle"),
    rules: ["After a jump, the next step starts a new chain.", "A chain must be reached by a jump."],
    problems: ["E306", "E201"],
    see: ["jumps"],
  },
  {
    id: "end-of-chart",
    group: "Chart",
    title: "End of a chart",
    description: "A step with nothing after it ends the chart: it stays active.",
    syntax: L("step done      // nothing after it: the chart stops here"),
    example: L("init idle", "-- start_btn", "step done", "-- TRUE -> idle"),
    rules: ["A chart usually loops back with a jump.", "Ending on a step is allowed (a warning); ending on a transition is not."],
    problems: ["W300", "E308"],
    see: ["jumps"],
  },
  // Branches
  {
    id: "select",
    group: "Branches",
    title: "select",
    description: "A choice between paths: one leg runs, the first whose condition is true.",
    syntax: L("select", "  -- condition", "  …", "|", "  -- condition", "  …", "end"),
    example: L("init wait", "-- part_present", "step measure 1s", "select", "  -- measure.done AND big", "  step push_big", "    on pusher_big", "  -- big_out -> wait", "|", "  -- measure.done AND NOT big", "  step push_small", "    on pusher_small", "  -- small_out -> wait", "end"),
    rules: ["Follows a step; each leg starts with a transition.", "Legs are tested left to right: the first true condition wins.", "A leg ends with a transition: a jump, or one that merges on the step after `end`.", "At least two legs, separated by `|`.", "`-- else` opens the last leg: true when every other leg is false."],
    problems: ["E211", "E212", "E213", "E214", "E207", "E208", "E224", "W700", "W704"],
    see: ["parallel", "jumps", "merge"],
  },
  {
    id: "parallel",
    group: "Branches",
    title: "parallel",
    description: "Paths that run at the same time; the chart goes on when all of them are done.",
    syntax: L("parallel", "  step …", "  …", "|", "  step …", "end", "-- condition"),
    example: L("init ready", "-- start_btn", "parallel", "  step fill", "  -- level_high", "  step full", "|", "  step mix 10s", "  -- mix.done", "  step mixed", "end", "-- TRUE -> ready"),
    rules: ["Follows a transition; each leg starts and ends with a step.", "Every leg starts together.", "The transition after `end` waits for every leg's last step.", "No jumps in or out."],
    problems: ["E215", "E216", "E217", "E218", "E305", "E302"],
    see: ["select", "nesting"],
  },
  {
    id: "nesting",
    group: "Branches",
    title: "Nesting",
    description: "A select or a parallel inside a leg of another one.",
    syntax: L("parallel", "  step a", "  select", "    …", "  end", "  step b", "|", "  …", "end"),
    example: L("init idle", "-- start_btn", "parallel", "  step check", "  select", "    -- ok", "    step good", "    -- TRUE", "  |", "    -- NOT ok", "    step bad", "    -- TRUE", "  end", "  step checked", "|", "  step move", "  -- in_place", "  step moved", "end", "-- TRUE -> idle"),
    rules: ["Branches can hold branches.", "Inside a `parallel`, a `select` must let one leg continue."],
    problems: ["E221"],
    see: ["select", "parallel"],
  },
  {
    id: "merge",
    group: "Branches",
    title: "Merging legs",
    description: "Paths that reach the same step join there.",
    syntax: L("-- a -> next", "…", "-- b -> next     // both reach the step `next`"),
    example: L("init idle", "select", "  -- auto_sw", "  step auto_run", "  -- stop_btn -> park", "|", "  -- NOT auto_sw", "  step manual", "  -- stop_btn -> park", "end", "", "step park", "-- TRUE -> idle"),
    rules: ["A step reached by several paths merges them: no extra line needed.", "Legs that don't jump merge on the step after `end`."],
    problems: ["E214"],
    see: ["jumps", "select"],
  },
  // Actions
  {
    id: "actions-st",
    group: "Actions",
    title: "Action lines (ST)",
    description: "What a step does: ST lines that run every scan while it is active.",
    syntax: L("step fill", "  valve [:=] 1;     // back to 0 when the step ends", "  count := 0;       // stays"),
    example: L("init idle", "-- start_btn", "step fill", "  valve [:=] 1;", "  IF level > 80 THEN", "    alarm [:=] 1;", "  END_IF;", "-- level_high -> idle"),
    rules: [
      "The lines under a step; they run every scan while it is active.",
      "`[:=]` is reset when the step ends; `:=` keeps its value.",
      "End each statement with `;`. Blocks: `IF … END_IF;`, `CASE … END_CASE;`, `FOR … END_FOR;`, `WHILE … END_WHILE;`, `REPEAT … UNTIL … END_REPEAT;`.",
      "Functions, one value each: ABS, SQRT, TRUNC, SIN, COS, TAN, ASIN, ACOS, ATAN (radians), DEG, RAD, LN, LOG; operators `+ - * / MOD **`.",
    ],
    problems: ["E209", "E422", "E423", "E424", "E425", "E426", "W403"],
    see: ["sugar", "qualifiers"],
  },
  {
    id: "sugar",
    group: "Actions",
    title: "on, set, reset",
    description: "Short forms to drive BOOL outputs from a step.",
    syntax: L("  on a, b       // a [:=] 1;  b [:=] 1;", "  set alarm      // alarm := 1;", "  reset alarm    // alarm := 0;"),
    example: L("init idle", "  reset done_lamp", "-- start_btn", "step run", "  on motor, run_lamp", "-- stop_btn", "step done", "  set done_lamp", "-- TRUE -> idle"),
    rules: ["Short forms of the usual BOOL outputs.", "The names are BOOL tags."],
    problems: [],
    see: ["actions-st", "qualifiers"],
  },
  {
    id: "qualifiers",
    group: "Actions",
    title: "Qualifiers N S R L D P",
    description: "When an action runs: while active, stored, reset, limited, delayed or once.",
    syntax: L("  N            // default: while active", "  S            // stored", "  R            // resets a stored action", "  L 5s         // limited", "  D 2s         // delayed", "  P            // once"),
    example: L("init idle", "-- start_btn", "step heat 20s", "  on heater", "  S", "    door_lock := 1;", "  L 5s", "    buzzer [:=] 1;", "  P", "    cycles := cycles + 1;", "-- heat.done", "step done", "  R", "    door_lock := 0;", "-- ack_btn -> idle"),
    rules: ["A line with only a qualifier starts an action; its lines follow, indented.", "L and D take a duration; the others don't.", "The lines before the first qualifier are an N action."],
    problems: ["E110", "E111", "E112"],
    see: ["actions-st", "sugar"],
  },
  // Tags
  {
    id: "tags-auto",
    group: "Tags",
    title: "Automatic tags and types",
    description: "Tags are created from their use and their type is inferred: no declaration needed.",
    syntax: L("a AND b        // BOOL", "n := n + 1;    // DINT", "t := 1.5;      // REAL"),
    example: L("init idle", "-- start_btn", "step run", "  speed := 1500;", "  ratio := 0.5;", "-- speed > 1000 AND sensor -> idle"),
    rules: ["Every name in conditions and actions is a tag.", "Its type comes from its use; BOOL when nothing says otherwise.", "The Tags panel lists them with their type and uses."],
    problems: ["E404", "W400", "W401"],
    see: ["tag-lines"],
  },
  {
    id: "tag-lines",
    group: "Tags",
    title: "tag lines and values",
    description: "A `tag` line gives a tag its type, its starting value and a description.",
    syntax: L('tag name [: TYPE [value]] ["description"]'),
    example: L('tag target : DINT = 10 "Parts per batch"', "tag t_cool : TIMER 3s", "tag ready : BOOL = 1", "", "init idle", "-- ready AND parts >= target", "step cool", "  TON(t_cool, 1, 0);", "-- t_cool.DN -> idle"),
    rules: ["Types: BOOL, SINT (8 bits), INT (16), DINT (32), LINT (64), unsigned USINT, UINT, UDINT, ULINT, REAL, LREAL, STRING (82 characters), TIMER, COUNTER, MESSAGE (its setup below it: `  MessageType = 'CIP Generic'`). A string type: `type STR_40 : STRING[40]`.", "An array: `tag levels : ARRAY[0..9] OF REAL` (indexes from 0), then values below it, one per line: `  [3] = 2.5`. `levels[i]` is one element.", "A STRING's value is in single quotes: `tag recipe : STRING = 'Batch A'`; `$'` is a quote inside, `$$` a dollar. A tag assigned a `'string'` is a STRING; `recipe.LEN` is its length.", "Value after the type: `= 1`, `= 2.5`; a TIMER's preset as a duration. A tag line may appear anywhere. A structure: `type Pump` … `end` (one member per line, `speed : REAL`), then `tag p : Pump` and its values below, `  speed = 1500`.", "An integer that overflows in the simulation wraps, as in the controller (INT 32767 + 1 = -32768), with a note in the trace."],
    problems: ["E408", "E409", "E417", "W404"],
    see: ["tags-auto", "io", "st-timers"],
  },
  {
    id: "st-timers",
    group: "Tags",
    title: "ST timers and counters",
    description: "Logix's ST forms of the timers, the counter and the one-shots: set the inputs, call, read the outputs.",
    syntax: L("tag t : FBD_TIMER 2s     // preset", "  t.TimerEnable := run;", "  TONR(t);", "  lamp := t.DN;"),
    example: L("tag t : FBD_TIMER 2s", "tag c : FBD_COUNTER = 3", "", "init idle", "-- start_btn", "step run", "  t.TimerEnable := 1;", "  TONR(t);", "  c.CUEnable := t.DN;", "  CTUD(c);", "-- c.DN -> idle"),
    rules: [
      "FBD_TIMER: TONR (on delay), TOFR (off delay), RTOR (keeps its time); inputs TimerEnable, PRE (ms), Reset; outputs ACC, EN, TT, DN.",
      "FBD_COUNTER: CTUD counts CUEnable's rising edges up, CDEnable's down; PRE, Reset; outputs ACC, DN, OV, UN.",
      "FBD_ONESHOT: OSRI sets OutputBit for one scan when InputBit rises, OSFI when it falls.",
      "The call takes the tag alone: `TONR(t);`. The preset may go on the tag line or in the code, `t.PRE := 2000;`.",
    ],
    problems: ["E403", "E409"],
    see: ["tag-lines", "actions-st"],
  },
  {
    id: "aoi",
    group: "Tags",
    title: "Add-On Instructions",
    description: "An instruction written once, with its parameters and logic, then used through instances.",
    syntax: L('aoi Name [rev 1.0] ["description"]', '  in|out|inout|local name[, name] : TYPE [= value] ["description"]', "  ladder Logic", "  rung …", "end"),
    example: L(
      'aoi Seal "Start / stop with a seal-in"',
      "  in Start, Stop : BOOL",
      "  out Run : BOOL",
      "  ladder Logic",
      "  rung | Start |  NOT Stop  ( Run )",
      "       | Run   |",
      "end",
      'tag m1 : Seal "Conveyor motor"',
      "",
      "init idle",
      "-- go",
      "step run",
      "  Seal(m1);",
      "-- m1.Run -> idle",
    ),
    rules: [
      "Parameters `in`, `out`, `inout` and `local` tags, one line each; an `in` or `out` parameter is a single number or BOOL (a STRING, a TIMER, a structure, an array, a MESSAGE or a MODULE is `inout`). `required` after the type: a call gives it; `alias Inputs.2`: it stands for a bit, an element or a member of another.",
      "Its logic is `ladder Logic` or `st Logic` (and routines it calls); inside, only its own names, EnableIn and EnableOut.",
      "An instance is a tag of its type, `tag m1 : Seal`; its members are EnableIn, EnableOut and the `in` / `out` parameters: `m1.Run`.",
      "A call: ladder `[Seal m1]`, ST `Seal(m1);`, the instance first, then each required parameter in order (every `inout` one is). In a rung, EnableIn is the power reaching the box and EnableOut its output.",
      "The simulation runs the logic on each instance, its local tags held per instance; export and import write the definitions as Studio does.",
    ],
    problems: ["E403", "E409", "E421"],
    see: ["tag-lines", "members"],
  },
  {
    id: "members",
    group: "Tags",
    title: "Step members",
    description: "Every step's status, readable anywhere: active, done, time, first scan, count.",
    syntax: L("fill.active   fill.X     step active", "fill.done     fill.DN    preset elapsed", "fill.time     fill.T     ms active", "fill.first    fill.FS    first scan", "fill.Count               times activated"),
    example: L("init idle", "-- start_btn", "step fill 5s", "  on valve", "-- fill.done OR fill.time > 4000 -> idle"),
    rules: ["Every step has these members; use them anywhere.", "A step name alone is not a value: write `fill.X`."],
    problems: ["E400", "E401", "W302"],
    see: ["after", "steps"],
  },
  {
    id: "io",
    group: "Tags",
    title: "io block",
    description: "Names for the PLC's inputs and outputs, so the code never uses raw addresses.",
    syntax: L("io", '  name  Local:1:I.Data.0  ["description"]', "  name  other_tag.member", "end"),
    example: L("io", '  start_btn  Local:1:I.Data.0  "Start"', "  motor      Local:1:O.Data.0", "  level      Local:3:I.Ch0Data", "end", "", "init idle", "-- start_btn AND level > 10", "step run", "  on motor", "-- NOT start_btn -> idle"),
    rules: ["Each line is an alias: a name for an I/O point or a tag member.", "An address ending in `.digits` is a bit: BOOL.", "Every I/O point is a tag, even unused."],
    problems: ["E413", "E414", "E415"],
    see: ["tag-lines", "controller", "modules"],
  },
  {
    id: "modules",
    group: "Tags",
    title: "module lines",
    description: "The I/O cards of the local chassis, so the io points are checked against them and the export names them.",
    syntax: L('module  Name  CATALOG  slot N  ["description"]'),
    example: L('module Buttons  1769-IQ16  slot 1  "Push buttons"', "module Relays   1769-OW8   slot 2", "", "io", "  start_btn  Local:1:I.Data.0", "  motor      Local:2:O.Data.0", "end", "", "init idle", "-- start_btn", "step run", "  on motor", "-- NOT start_btn -> idle"),
    rules: [
      "A point's address `Local:1:…` is on the card in slot 1: an output on an input card, or a bit past its points, is an error (1769, 5069 and 1756 cards qSFC knows; others are accepted).",
      "Once there are module lines, a point at a slot none of them declares gets a warning.",
      "The export (a Program) refers to the card by its name; your project must have the cards: after the export, the message lists them.",
    ],
    problems: ["E427", "E428", "W406"],
    see: ["io"],
  },
  {
    id: "controller",
    group: "Tags",
    title: "controller block",
    description: "Tags and step tags shared by every program of the controller.",
    syntax: L("controller", "  tag …", "  io … end", "  sfc tags step, transition", "end"),
    example: L("controller", '  tag stop_req : BOOL = 1 "Stop at end of cycle"', "  io", "    e_stop  Local:1:I.Data.15", "  end", "  sfc tags idle", "end", "", "init idle", "-- e_stop AND NOT stop_req", "step run", "-- stop_req -> idle"),
    rules: ["Tags shared by every program of the controller.", "`sfc tags`: steps and transitions whose own tags are shared too.", "Before the first routine; a tag lives at one place only."],
    problems: ["E223", "E418", "E419"],
    see: ["io", "uses"],
  },
  // Program
  {
    id: "header",
    group: "Program",
    title: "program, course, author",
    description: "The program's name and title, and the course and author lines for printing.",
    syntax: L('program name ["Title"]', 'course "…"', 'author "…"'),
    example: L('program tank "Tank filling"', 'course "Automation 101"', 'author "Your name"', "", "init idle", "-- start_btn -> idle"),
    rules: ["Before the first routine, once each.", "`course` and `author` are printed only."],
    problems: ["E210"],
    see: ["routines"],
  },
  {
    id: "routines",
    group: "Program",
    title: "Routines",
    description: "A program holds several routines: SFC charts, ST and ladder.",
    syntax: L("sfc name      // a chart", "st name       // ST lines"),
    example: L("st main", "  call fill;", "  busy := fill_run.X;", "", "sfc fill", "init fill_idle", "-- start_btn", "step fill_run 5s", "-- fill_run.done -> fill_idle"),
    rules: ["The first routine is the main one: it runs every scan.", "The others run when called.", "Names are shared by the whole file."],
    problems: ["E222", "W600", "W603"],
    see: ["call", "sfr-sfp", "uses"],
  },
  {
    id: "call",
    group: "Program",
    title: "call",
    description: "Runs another routine of the program, from an action, an ST routine or a rung.",
    syntax: L("call name;", "JSR(name, 0);"),
    example: L("st main", "  call cycle;", "", "sfc cycle", "init wait", "-- start_btn", "step run", "-- stop_btn -> wait"),
    rules: ["A statement: in an action or an ST routine, not in a condition.", "Called from an SFC action, the routine runs while the step is active."],
    problems: ["E600", "E601", "E602", "W601", "W602"],
    see: ["routines", "uses"],
  },
  {
    id: "sfr-sfp",
    group: "Program",
    title: "SFR and SFP",
    description: "Resets a chart to a step, or pauses and resumes it, from another routine.",
    syntax: L("SFR(routine, step);       // reset a chart to a step", "SFP(routine, Pause);      // pause it", "SFP(routine, Execute);    // resume it"),
    example: L("st main", "  call modes;", "  call cycle;", "", "sfc modes", "init manual", "  SFR(cycle, wait);", "  SFP(cycle, Pause);", "-- auto_sw", "step automatic", "  SFP(cycle, Execute);", "-- NOT auto_sw -> manual", "", "sfc cycle", "init wait", "-- start_btn", "step run", "-- stop_btn -> wait"),
    rules: ["The routine is an SFC routine.", "SFR's step: a step of that routine."],
    problems: ["E603", "E604"],
    see: ["call", "routines"],
  },
  {
    id: "uses",
    group: "Program",
    title: "uses",
    description: "Names the program's routines that are not in this file.",
    syntax: L("uses name, name (main)"),
    example: L("uses INIT, MainRoutine (main)", "", "sfc cycle", "init idle", "  JSR(INIT);", "-- start_btn", "step run", "-- stop_btn -> idle"),
    rules: ["Routines of the program that are not in this file.", "`call`, `JSR`, `SFR`, `SFP` may name them.", "`(main)`: that routine is the main one."],
    problems: ["E600", "E309"],
    see: ["routines", "outside"],
  },
  {
    id: "outside",
    group: "Program",
    title: "Elements of other routines",
    description: "Reaches a step, transition or action of a routine that is not in this file.",
    syntax: L("Step_017.DN   Tran_005   Action_002.Q", "tag Step_016 : SFC_STEP"),
    example: L("uses Sorting", "", "init idle", "-- start_btn AND Step_017.X", "step run", "  Step_016.Count := 0;", "-- stop_btn -> idle"),
    rules: ["A step, transition or action of a routine not in this file, by its tag name.", "Its number is never given to this file's elements.", "Declare it to create it: `tag Step_016 : SFC_STEP`."],
    problems: ["E405", "E401"],
    see: ["uses", "controller"],
  },
  {
    id: "files",
    group: "Program",
    title: "Export and import",
    description: "Moving programs to and from the PLC's software as L5X files.",
    syntax: L("File → Export L5X        File → Open an L5X…        File → Tidy an L5X…"),
    rules: ["Export writes the chart as an L5X project file, with its tags.", "Open an L5X reads one back into qSFC.", "Tidy only rearranges an L5X chart's layout.", "A step named `s3` keeps the number 3 (`tr3` for a transition)."],
    problems: ["E501", "E502"],
    see: ["routines"],
  },
  {
    id: "app",
    group: "Program",
    title: "In the app",
    description: "Shortcuts and features of the editor.",
    syntax: L("F1 cheat sheet   Ctrl+F find   Ctrl+P print   F12 go to definition"),
    rules: ["Click a problem to go to its line; Ctrl+C copies it.", "Click a tag in the Tags panel to see where it is used; its Cross reference tab shows, for each tag, where it is declared, the routines using it, and each use read (R) or written (W): click one to go there; its filters show the routine at the cursor, tags written in two routines or more, never written, or never read.", "Patterns (snippets): on an empty line, type the start of one or press Ctrl+Space, then Tab through the names; in a ladder routine they are whole rungs.", "The Examples menu opens ten ready programs, from start / stop to ladder, SFC and ST together.", "View → Colors: by role (default), color-blind safe, or classic; View → Structure column shows S and T beside each step and transition."],
    problems: [],
    see: ["lines"],
  },
  {
    id: "tests",
    group: "Program",
    title: "Tests",
    description: "Checks the program in the simulation: each `test` block starts it and says what must happen.",
    syntax: L('test "name"', "  set level = 80          // a tag's value; alone, 1", "  pulse start_btn         // 1 for one scan", "  wait 5s", "  expect fill AND valve   // a step's name: it is active", "  expect idle within 5s", "end"),
    example: L("init idle", "-- start_btn", "step fill 5s", "  on valve", "-- fill.done -> idle", "", 'test "fills for 5 s"', "  pulse start_btn", "  expect fill within 1s", "  expect valve", "  expect idle within 6s", "  expect NOT valve", "end"),
    rules: ["The tests run after each change; **Tests** in the bottom panel gives the results, and `▶ Simulate` replays one up to where it stops.", "`expect` checks now; with `within`, it waits until the condition is true. Leave some margin: a 5 s step ends a scan or two after 5 s.", "`set` and `pulse` lines that follow each other act together, at the next scan (100 ms).", "Tests are never exported, and a failed test doesn't stop the export.", "Command line: `qsfc test file.qsfc` (exit code 1 when one fails)."],
    problems: ["W900", "W901"],
    see: ["app"],
  },
  {
    id: "rename",
    group: "Program",
    title: "Rename and drafts",
    description: "Renaming a name everywhere, and getting unsaved work back.",
    syntax: L("F2   rename the tag, step, transition or routine at the cursor"),
    rules: ["F2 changes the name everywhere the program writes it; `Rename…` in the Cross reference too.", "Comments, descriptions, members, types and Add-On Instructions keep theirs.", "One Ctrl+Z undoes it.", "Unsaved text is kept in the browser as a draft: after a crash or a closed tab, QuickSFC offers it back at the next start.", "Saving the file, or discarding its changes, removes the draft."],
    problems: [],
    see: ["app"],
  },
  {
    id: "rung",
    group: "Ladder",
    title: "ladder and rung",
    description: "A ladder routine is a list of rungs, each read left to right.",
    syntax: L("ladder name", "rung conditions  outputs  \"comment\""),
    example: L("ladder main", "rung start_btn  NOT stop_btn  ( motor )  \"Start / stop\""),
    rules: ["Left to right is in series: conditions, then outputs.", "A rung ends with an output.", "A blank line ends a rung.", "The rung comment: the `//` lines just above it (no blank line between), or `\"…\"` at the end of the line.", "`rung XIC(a) OTE(b);` (ending with `;`) is kept as written."],
    problems: ["E800", "E801", "E807", "E810"],
    see: ["contacts", "coils", "branches"],
  },
  {
    id: "contacts",
    group: "Ladder",
    title: "Contacts",
    description: "The conditions of a rung: contacts and comparisons that pass the power.",
    syntax: L("tag   NOT tag   count >= 10   rising tag", "a AND (b OR c)"),
    example: L("ladder main", "rung rising start_btn  count < 10  [count := count + 1]"),
    rules: ["A tag is a normally open contact; `NOT tag`, normally closed.", "Comparisons: `>=`, `>`, `<=`, `<`, `=`, `<>`.", "`rising x`: true for one scan when `x` comes on.", "Parentheses with one tag are a coil: `a AND (b)` is an error."],
    problems: ["E805", "E806", "E812"],
    see: ["coils", "branches"],
  },
  {
    id: "coils",
    group: "Ladder",
    title: "Coils",
    description: "The outputs of a rung: coils that follow the power, latch or unlatch a BOOL.",
    syntax: L("( x )   (L x)   (U x)   (set x)   (reset x)"),
    example: L("ladder main", "rung fault  (L alarm)", "rung ack_btn  (U alarm)", "rung alarm  ( horn )"),
    rules: ["`( x )`: on while the rung is true.", "`(L x)` / `(set x)` latch, `(U x)` / `(reset x)` unlatch.", "Several outputs side by side are in series; one per row is a branch."],
    problems: ["W800"],
    see: ["contacts", "boxes"],
  },
  {
    id: "boxes",
    group: "Ladder",
    title: "Boxes",
    description: "Instructions in a rung: timers, counters, assignments, calls and other boxes.",
    syntax: L("[TON t 2s]  [TOF t 2s]  [RTO t 2s]  [CTU c 10]  [CTD c 10]  [RES t]", "[x := expr]  [call routine]  [NAME a b]"),
    example: L("ladder main", "rung part_in  [TON settle 2s]", "rung settle.DN  [CTU parts 5]", "rung reset_btn  [RES parts]"),
    rules: ["The tag of a timer or counter gets its type from the box; its preset is kept in the tag.", "Members: `.DN`, `.EN`, `.TT`, `.ACC`, `.PRE`.", "`[x := expr]` is a move or a calculation.", "Any other instruction: its name, then its arguments (spaces or commas)."],
    problems: ["E808", "E809", "E811"],
    see: ["coils", "rung"],
  },
  {
    id: "branches",
    group: "Ladder",
    title: "Branches",
    description: "Rows in parallel in a rung: OR conditions, or several outputs.",
    syntax: L("rung | a |  ( x )", "     | b |"),
    example: L("ladder main", "rung | a  | b |  |  ( out )", "     |    | c |  |", "     | d         |"),
    rules: ["Top to bottom is in parallel: each `|` starts a row.", "The rows of one branch start on the same column.", "A closing `|`, on the same column in every row, ends a branch that something follows.", "A branch may sit in a row (nested), or beside another one.", "Hover a rung: Rewrite in bars turns OR into a branch, Rewrite in logic turns a branch of conditions back into OR."],
    problems: ["E802", "E803", "E801"],
    see: ["rung", "contacts"],
  },
];

export const REFERENCE_GROUPS = ["Basics", "Chart", "Branches", "Actions", "Tags", "Program", "Ladder"] as const;

export function findLesson(id: string): Lesson | undefined {
  return LESSONS.find((l) => l.id === id);
}

export function findEntry(id: string): RefEntry | undefined {
  return REFERENCE.find((e) => e.id === id);
}

/** Entries matching a search: in the title first, then the syntax, the rules and the codes. */
export function searchReference(query: string): RefEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...REFERENCE];
  const score = (e: RefEntry): number =>
    e.title.toLowerCase().includes(q)
      ? 3
      : e.syntax.toLowerCase().includes(q) || e.description.toLowerCase().includes(q)
        ? 2
        : e.rules.some((r) => r.toLowerCase().includes(q)) || e.problems.some((c) => c.toLowerCase() === q)
          ? 1
          : 0;
  return REFERENCE.filter((e) => score(e) > 0).sort((a, b) => score(b) - score(a));
}
