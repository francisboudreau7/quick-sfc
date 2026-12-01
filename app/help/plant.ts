/**
 * Learning qSFC → "A whole plant, part by part": the juice plant example (Examples → A whole
 * plant, examples/juice_plant.qsfc) explained section by section. Each excerpt is the example's
 * own text (test/app/help.test.ts checks it), so the page and the program never drift apart.
 */
import { findExample } from "../examples.js";
import type { Lesson } from "./content.js";

const L = (...lines: string[]): string => `${lines.join("\n")}\n`;

export const PLANT_LESSON: Lesson = {
  id: "whole-plant",
  title: "A whole plant, part by part",
  lead:
    "The juice plant (Examples → A whole plant) puts everything together: a batch kitchen makes juice, a buffer tank holds it, a bottling line fills, caps and packs it. One program, five routines, a structure, an Add-On Instruction and a simulated machine. This page reads it part by part.",
  example: findExample("juice-plant")!.source,
  exampleId: "juice-plant",
  sections: [
    {
      title: "The plant and its routines",
      text: [
        "The kitchen fills a mix tank with water and concentrate, mixes, pasteurizes at 85 °C, checks the batch and pumps it to the buffer tank (or drains it if it is off-spec). The bottling line takes juice from the buffer: it brings a bottle under the filler, fills 1 L, caps it, and closes a case every 6 bottles. The order is 4 cases.",
        "Five routines share the work. `main` (ladder) runs every scan: start / stop, the motor, the interlocks, the counters and the stack light; it calls the others. `kitchen` and `bottling` are two SFC charts that run side by side, one batch and one bottle at a time. `alarms` (ST) latches the faults. `plant_model` (ST) is not part of the control: it plays the machine, so the simulation runs by itself.",
        "The two charts never talk to each other directly: they meet through the buffer tank's level (`buffer.level`) and a few shared tags (`plant_on`, `fault`). That is what keeps each one simple.",
      ],
    },
    {
      title: "Data: a structure, values, an array, text",
      text: [
        "`type Tank` declares a structure with two members. `mix_tank` and `buffer` are two tags of that type; the indented line below a tag gives a member its starting value (`temp = 18.0`). In the code, a member is `mix_tank.level`.",
        "`batch_log` is an array of 5 REALs (indexes 0 to 4), `log_i` the next place to write. `kitchen_txt` and `line_txt` are STRINGs: the charts write what they are doing there, so the live tags read like a log. `spoil_sw` and `motor_trip` have no type: a tag used as a contact is a BOOL. They exist only to try faults in the simulation.",
      ],
      code: L(
        "type Tank \"What a tank's transmitters read\"",
        "  level : REAL \"Level, %\"",
        "  temp  : REAL \"Temperature, °C\"",
        "end",
        "",
        "tag mix_tank : Tank \"TK-101 mix tank\"",
        "  temp = 18.0",
        "tag buffer : Tank \"TK-201 buffer tank, cooled\"",
        "  temp = 4.0",
      ),
    },
    {
      title: "Inputs and outputs: the io block",
      text: [
        "The `io` block gives each module bit a name and a description: the code then says `start_btn`, never `Local:1:I.Data.0`. On export each line becomes an alias tag, so the program reads the same in the PLC's software. Moving a wire to another terminal is one line to change here, nothing in the logic.",
      ],
      code: L(
        "io",
        "  // operator panel",
        "  start_btn      Local:1:I.Data.0   \"Start (green)\"",
        "  stop_btn       Local:1:I.Data.1   \"Stop (red)\"",
        "  e_stop         Local:1:I.Data.2   \"Emergency stop pressed\"",
      ),
    },
    {
      title: "An Add-On Instruction: the Motor starter",
      text: [
        "`aoi Motor` is an instruction written once and used for every motor: its parameters (`in`, `out`), a `local` timer of its own, and its logic as a ladder routine. Each motor gets an instance, here `tag conv : Motor`, which holds its own copy of everything.",
        "The logic runs the contactor on `Cmd` unless the motor is faulted; if the contactor's auxiliary contact (`Feedback`) doesn't close within 2 s, `Fault` latches until `Reset`. That watchdog is the classic way to catch a tripped overload or a broken contactor.",
      ],
      code: L(
        "aoi Motor rev 1.0 \"Motor starter: run command, feedback check, latched fault\"",
        "  in Cmd : BOOL \"Run command\"",
        "  in Feedback : BOOL \"Contactor auxiliary contact\"",
        "  in Reset : BOOL \"Fault reset\"",
        "  out Run : BOOL \"Contactor coil\"",
        "  out Fault : BOOL \"No feedback within 2 s\"",
        "  local FbCheck : TIMER \"Feedback watchdog\"",
        "  ladder Logic",
        "  rung Cmd  NOT Fault  ( Run )",
        "  rung Run  NOT Feedback  [TON FbCheck 2s]",
        "  rung FbCheck.DN  (L Fault)",
        "  rung Reset  (U Fault)",
        "end",
      ),
    },
    {
      title: "main: start / stop, the motor, the calls",
      text: [
        "The first rung is a seal-in: `start_btn` turns `plant_on` on, and `plant_on`'s own contact (the second row of the branch) holds it after the button is released. The stop button, the e-stop or a finished order (`order_ctr.DN`) break it. Dropping `plant_on` doesn't freeze anything: each chart finishes its batch or its bottle and waits.",
        "The motor goes through its instruction: the bottling chart asks for the conveyor (`conveyor_cmd`), a rung passes the request to `conv.Cmd`, `[Motor conv]` runs the starter's logic on the instance, and `conv.Run` drives the real output. Then `main` calls `alarms`, `kitchen` and `bottling`, every scan.",
      ],
      code: L(
        "rung | start_btn |  NOT stop_btn  NOT e_stop  NOT order_ctr.DN  ( plant_on )",
        "     | plant_on  |",
        "rung [call plant_model]  \"The simulated machine: on a real PLC, delete this rung\"",
        "rung conveyor_cmd  NOT fault  ( conv.Cmd )  \"The conveyor, through its Motor AOI\"",
        "rung ack_btn  ( conv.Reset )",
        "rung [Motor conv]",
        "rung conv.Run  ( conveyor )",
      ),
    },
    {
      title: "main: interlocks, counters and the stack light",
      text: [
        "The kitchen chart never drives a valve directly: it sets a request (`water_cmd`, `conc_cmd`, `steam_cmd`) and one rung decides. With the e-stop or a high-high level (`mix_hh`), no request gets through, whatever step is active. Keeping the safety in one place is easier to check than spreading it over the steps.",
        "`[CTU order_ctr 4]` counts the cases (one each time the `pack_case` step becomes active); its `.DN` ends the order and `[RES order_ctr]` starts the next one. `transfer.Count` is how many times the step `transfer` ran: the number of good batches, without a counter. `[RTO uptime 24h]` keeps the production time across stops, and `rising fault` counts each new fault once.",
        "The red lamp blinks with a timer that resets itself: `blink` runs while there is a fault, and when it is done (`blink.DN`) the next rung resets it, so the lamp follows the timer on and off.",
      ],
      code: L(
        "rung NOT e_stop  NOT mix_hh",
        "  | water_cmd  ( water_valve )",
        "  | conc_cmd   ( conc_pump )",
        "  | steam_cmd  ( steam_valve )",
        "rung pack_case.active  [CTU order_ctr 4]  \"Cases packed for this order\"",
        "rung reset_btn  [RES order_ctr]",
        "rung [good_batches := transfer.Count]  \"A step's .Count: how many batches went to the buffer\"",
        "rung plant_on  [RTO uptime 24h]  \"Production time, kept across stops\"",
        "rung rising fault  [faults := faults + 1]",
      ),
    },
    {
      title: "kitchen: filling with three things at once",
      text: [
        "The chart waits in `k_idle` until the plant runs, nothing is faulted and the buffer has room (below 30 %). Then `parallel` starts three legs together: water, concentrate, and a 2 s rinse of the filler line. Each leg ends in a waiting step (`water_ok`, `conc_ok`, `rinsed`); the transition after `end` fires only when all three are there.",
        "`on water_cmd` keeps the request on while the step is active, and off as soon as it ends. `step rinse 2s` gives the step a preset: `rinse.done` is true after 2 s, which is the leg's transition.",
      ],
      code: L(
        "-- plant_on AND NOT fault AND buffer.level < 30.0",
        "parallel",
        "  step add_water \"Water: 600 L\"",
        "    on water_cmd",
        "    kitchen_txt := 'Filling';",
        "  -- water_l >= 600.0",
        "  step water_ok",
        "|",
        "  step add_conc \"Concentrate: 250 kg\"",
        "    on conc_cmd",
        "  -- conc_kg >= 250.0",
        "  step conc_ok",
        "|",
        "  step rinse 2s \"Rinse the filler line meanwhile\"",
        "    on rinse_valve",
        "  -- rinse.done",
        "  step rinsed",
        "end",
      ),
    },
    {
      title: "kitchen: mixing and pasteurizing, with qualifiers",
      text: [
        "Action qualifiers say when an action acts. In `mix`, `D 1s` delays the high speed: the agitator starts slow and speeds up once the solids are wet. In `heat`, `L 2s` limits the steam boost to the first 2 seconds, and `P` runs once when the step starts: it counts the pasteurization attempts.",
        "In `hold`, `[:=]` is a non-retentive assignment: `steam_cmd` follows the temperature while the step is active, and goes back to 0 when the step ends. That is a small thermostat in one line.",
      ],
      code: L(
        "step mix 3s \"Agitate\"",
        "  on agitator",
        "  kitchen_txt := 'Mixing';",
        "  D 1s",
        "    on agit_high                      // high speed once the solids are wet",
        "-- mix.done",
        "step heat \"Pasteurize: heat to 85 °C\"",
        "  on agitator, steam_cmd",
        "  kitchen_txt := 'Heating';",
        "  L 2s",
        "    on steam_boost                    // boost for the first 2 s only",
        "  P",
        "    attempts := attempts + 1;",
        "-- mix_tank.temp >= 85.0",
        "step hold 3s \"Hold at 85 °C\"",
        "  on agitator",
        "  steam_cmd [:=] mix_tank.temp < 86.0;    // keep the temperature",
      ),
    },
    {
      title: "kitchen: the verdict, a choice of three",
      text: [
        "After the check, `select` chooses one path. A good batch (`brix_ok`) is pumped to the buffer; on its first scan (`P`) the batch temperature goes into `batch_log`, which wraps around after 5 entries. A bad batch goes back to `heat` for a second pasteurization (the jump `-> heat`, while `attempts < 2`). If it fails again, `else` drains it: its `S` action sets `waste_lamp` and keeps running after the step, and `L 2s` sounds the horn for 2 s.",
        "The next good batch's `R` action stops that stored action (it writes the same tag) and clears the lamp. The legs are tried in the order they are written, the first true one wins, and `else` is true only when no other leg is.",
      ],
      code: L(
        "select",
        "  -- good: brix_ok",
        "  step transfer \"Pump to the buffer tank\"",
        "    on transfer_pump",
        "    kitchen_txt := 'Transfer to the buffer';",
        "    P",
        "      batch_log[log_i] := mix_tank.temp;",
        "      log_i := log_i + 1;",
        "      IF log_i > 4 THEN",
        "        log_i := 0;",
        "      END_IF;",
        "    R",
        "      waste_lamp := 0;                // a good batch clears the dump lamp",
        "  -- mix_tank.level <= 0.0 -> k_idle",
        "|",
        "  -- retry: attempts < 2 AND NOT brix_ok -> heat    // pasteurize once more",
        "|",
        "  -- else",
        "  step dump \"Off-spec: drain to the waste\"",
      ),
    },
    {
      title: "bottling: one bottle per cycle",
      text: [
        "The bottling chart is a loop: `index` runs the conveyor until the photo-eye sees a bottle, `fill_bottle` fills 1 L, `cap 500ms` caps it and counts it. Then `select` decides where it goes: a full case is closed (`pack_case`, then back to `b_idle` after 1.5 s), the line stops if the plant is stopping or the buffer runs low, and otherwise (`else -> index`) the next bottle comes.",
        "`after 1500ms` in a transition is the time since the step above became active: no timer tag to declare.",
      ],
      code: L(
        "step outfeed \"Where does the bottle go?\"",
        "select",
        "  -- case_full: in_case >= case_size",
        "  step pack_case \"Close the case\"",
        "    on case_packer",
        "    line_txt := 'Packing a case';",
        "    P",
        "      in_case := 0;",
        "  -- after 1500ms -> b_idle",
        "|",
        "  -- stop_line: in_case < case_size AND (NOT plant_on OR fault OR buffer.level < 5.0) -> b_idle",
        "|",
        "  -- else -> index",
        "end",
      ),
    },
    {
      title: "alarms: a latched fault in ST",
      text: [
        "A fault is latched: once the e-stop, the conveyor's `conv.Fault` or the high-high level has set it, it stays until someone presses `ack_btn`, and only if the cause is gone (the first `IF` keeps setting it while the cause is there). Both charts check `fault` before each start, so a fault stops the plant at a clean point instead of in the middle of a fill. `alarm_txt` says which alarm it is.",
      ],
      code: L(
        "  IF e_stop OR conv.Fault OR mix_hh THEN",
        "    fault := 1;",
        "  ELSIF ack_btn THEN",
        "    fault := 0;",
        "  END_IF;",
      ),
    },
    {
      title: "plant_model: a machine to play with",
      text: [
        "`plant_model` answers the outputs like the real machine would: an open water valve adds water and level, steam heats the tank, a running conveyor moves the bottle toward the eye (after 8 scans), the filler adds 100 mL per scan. `spoil_sw` makes the quality check fail and `motor_trip` takes away the motor's feedback, so you can try the fault paths.",
        "On a real PLC the transmitters, the flowmeters and the photo-eye give these values: delete the rung `[call plant_model]` and the routine. Nothing else changes.",
      ],
      code: L(
        "  conv.Feedback := conveyor AND NOT motor_trip;",
        "  IF conv.Feedback THEN                  // only a running motor moves the bottles",
        "    bottle_pos := bottle_pos + 1;",
        "    fill_ml := 0;",
        "  END_IF;",
        "  bottle_eye := bottle_pos >= 8;",
      ),
    },
    {
      title: "Exporting it",
      text: [
        "The export writes the whole program in one file for the PLC's software: the two charts as SFC routines with the same layout, `main` as a ladder routine, `alarms` and `plant_model` as ST routines, the `Tank` data type, the `Motor` Add-On Instruction with its instance, the io names as alias tags, and every tag with its value and description. Import it into a project as a program, then delete `plant_model` and its call before running a real machine.",
      ],
    },
  ],
  summary: [
    ["parallel … | … end", "three legs at once; the transition after `end` waits for all of them"],
    ["select … | … end", "one path out of several, tried in order; `else` when none is true"],
    ["D 1s, L 2s, P, S, R", "delayed, limited, once on entry, stored (keeps running after the step), reset a stored action"],
    ["aoi Motor … end", "an instruction written once; `tag conv : Motor`, then `[Motor conv]`"],
  ],
  tries: [
    { prompt: "Open the example, simulate (F5) and click `start_btn`: watch the three filling legs run at once, then mixing, heating and the transfer. The bottling line starts once the buffer has juice." },
    { prompt: "Watch both charts side by side: the kitchen makes the next batch while the line bottles the last one. `kitchen_txt`, `line_txt` and the tanks' `level` / `temp` follow along in the live tags." },
    { prompt: "Turn `spoil_sw` on during a batch: the check fails, the batch is pasteurized again (twice at most), then dumped; `waste_lamp` stays on until the next good batch." },
    { prompt: "Turn `motor_trip` on while the conveyor runs: after 2 s the Motor instruction reports a fault, the line stops and `red_lamp` blinks. Turn `motor_trip` off, then click `ack_btn`." },
    {
      prompt: "Make the order 6 cases of 12 bottles instead of 4 cases of 6.",
      solution: L("tag case_size : DINT = 12 \"Bottles per case\"", "", "rung pack_case.active  [CTU order_ctr 6]  \"Cases packed for this order\""),
    },
  ],
};
