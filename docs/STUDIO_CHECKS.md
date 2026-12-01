# Studio checks to do

What qSFC writes or reads that has not been imported into Studio 5000 yet. At the end of the
ladder phase (5a–5e), a test pack in `testpack/` covers every open line below, so it can all be
checked in one sitting. Tick a line (and remove `UNVERIFIED` from the code) once Studio accepts it.

## Phase 5 · ladder

Test pack: **testpack/tp16_ladder** (`.qsfc`, `.L5X`, `.diagram.txt`) covers L1–L10; its README section says what to look at. L11 is done by hand. L1–L10 verified by a Studio import of tp16 (2026-11-30).

| # | What | Where in the code | How to check |
|---|---|---|---|
| ✅ L1 | An RLL routine written by qSFC: `<RLLContent>`, rungs numbered from 0, `<Comment>` before `<Text>` (format from Test_Basic, but never written by qSFC itself) | `src/l5x/index.ts` `rllRoutine` | Import; open the routine; rung comments shown, a multi-line one (CRLF inside) on its lines |
| ✅ L2 | A routine with no rung gets one `NOP();` rung | `rllRoutine` | Import `ladder empty` with no rung |
| ✅ L3 | COUNTER tag: L5K `[0,PRE,0]`, members PRE ACC CU CD DN OV UN | `src/l5x/index.ts` `counterTag` | Import `[CTU c1 10]`; tag shows PRE = 10 |
| ✅ L4 | TIMER preset from a box (`[TON t1 2s]` → tag PRE 2000, rung `TON(t1,?,?)`) | `src/tags/analyze.ts` presets, `src/ladder/export.ts` | Import; TON shows Preset 2000 |
| ✅ L5 | Outputs in series on one line (`XIC(a)OTE(b)OTE(c);`) | `src/ladder/export.ts` | Import; Verify gives no error |
| ✅ L6 | Empty branch row (`[XIC(a),]`) | `src/ladder/export.ts` | Import a rung with an empty row |
| ✅ L7 | Nested branches and two branches side by side | `src/ladder/export.ts` | Import; drawing matches qSFC's |
| ✅ L8 | `ONS(x_ons)` storage bit created as a BOOL program tag | `src/tags/analyze.ts` (rising) | Import `rising start_btn` |
| ✅ L9 | `[x := expr]` as MOV / ADD / SUB / MUL / DIV / CPT | `src/ladder/export.ts` | Import; Verify |
| ✅ L10 | Instructions passed through unchecked (`[SFR seq, s1]`, `[OSR a b]`, `[MSG …]`) | `src/ladder/export.ts` | Import; Verify |
| ✅ L11 | Import of a ladder routine with a COUNTER, OSR, CPT, nested branches (a Studio export, read back) | `src/import/index.ts` | Export a ladder routine from Studio, import it in QuickSFC, export again, re-import in Studio |

## Phase 6a · data types

Test packs: **testpack/tp18_integers** covers T1–T3, **tp20_strings** T4–T6, **tp21_arrays** T7–T9, **tp22_structures** T10–T12, **tp23_aoi** A1–A4, **tp24_logix_forms** T13–T19; their README sections say what to look at. Phase 6 is checked in Studio in one session, once all of it is built (decided 2026-11-30): the packs pile up until then.

| # | What | Where in the code | How to check |
|---|---|---|---|
| T1 | SINT, INT, LINT tags with a value: `DataType="INT"`, L5K and Decorated as DINT's | `src/l5x/index.ts` intTag | Import; the tags show their type and value |
| T2 | They work in ST and ladder (`medium := medium + 1;`, `[MOV ratio medium]`, `medium > 30000`) | (Studio itself) | Verify: 0 errors; optionally run: `medium` reaches 32767 then wraps, MOV of 2.5 gives 2 |
| T3 | Studio's export of them reads back as `tag x : INT = …` | `src/import/index.ts` | Export the program from Studio, open it in QuickSFC: same tag lines |
| T4 | STRING tags (testpack/tp20_strings): the tag line (no Radix), L5K `[LEN,'DATA']` and Decorated LEN / DATA as the STRING members Studio writes (tp19) | `src/l5x/index.ts` stringTag | Import; `recipe` shows Batch A, `note` Operator's note, `message` empty |
| T5 | `recipe.LEN`, string assignment and comparison in ST and conditions | (Studio itself) | Verify: 0 errors |
| T6 | Studio's export of STRING tags reads back as `tag x : STRING = '…'` | `src/import/index.ts` | Export the program, open it in QuickSFC: same tag lines |
| T7 | Array tags (testpack/tp21_arrays): `Dimensions="N"`; DINT as Studio's own (LogixLibraries); REAL, BOOL (32 bits per DINT in L5K), STRING, TIMER (a preset per element) in the same shape | `src/l5x/index.ts` arrayTag | Import; each array shows its size and the values written |
| T8 | Elements in ladder: `MOV(7,counts[i])` (a variable index), `TON(timers[1],?,?)` with its preset in the tag, `XIC(flags[3])`, `timers[1].DN`, `ADD(levels[1],1.0,levels[2])` | (Studio itself) | Verify: 0 errors; optionally run: `done` after 3 s with `flags[3]` on |
| T9 | Studio's export of arrays reads back as `tag x : ARRAY[0..N] OF T` and `[i] = v` lines | `src/import/index.ts` | Export the program, open it in QuickSFC: same lines |
| T10 | User-defined types (testpack/tp22_structures): `<DataType>` in the context; BOOL members as `BIT` of a hidden `ZZZZZZZZZZ…` SINT; an array, a STRING, a TIMER and another type as members; `<Dependencies>` | `src/l5x/structs.ts` dataTypeLines | Import; Data Types → User-Defined shows Pump and Line with their members and descriptions |
| T11 | Tags of those types with values: L5K and Decorated data (the shape of Studio's own, which tp19 reads back and writes again identically) | `src/l5x/structs.ts` | `p1` shows ready 1, speed 1500, faults[2] 7, name P-101, start_t PRE 3000; `line1.pumps[1]` speed 20, name P-202 |
| T12 | Members in ladder and ST: `TON(p1.start_t,?,?)`, `XIC(p1.start_t.DN)OTE(p1.running)`, `MOV(2,line1.count)`, `line1.pumps[i].speed := p1.speed / 2.0` | (Studio itself) | Verify: 0 errors |
| A1 | Add-On Instruction definitions (testpack/tp23_aoi): `<AddOnInstructionDefinitions>` in the context; EnableIn / EnableOut, Input / Output parameters with default data, an InOut parameter, local tags (a BOOL, a TIMER), a ladder Logic and an ST Logic | `src/l5x/aoi.ts` | Import; Add-On Instructions shows Seal (rev 1.2) and Scale with their parameters, local tags and logic |
| A2 | Instances: L5K with the BOOLs packed in a leading DINT, then the other members (tp19's GEMMA instance writes back identically) | `src/l5x/structs.ts` aoiL5K | `m1` EnableIn 1; `lvl.Span` 250; `pumps` two instances |
| A3 | Calls: `Seal(m1,starts)` in a rung, `Seal(pumps[i],pump_starts)` (an element, EnableOut as the rung's output), `Scale(lvl);` in an SFC action | (Studio itself) | Verify: 0 errors |
| A4 | Studio's export of a program with AOIs reads back as `aoi` blocks, instances and calls | `src/import/aoi.ts` | Export the program, open it in QuickSFC: the same blocks (tp19's GEMMA already does) |
| T13 | Unsigned integers (testpack/tp24_logix_forms): `counts : UDINT = 4000000000`, `level : USINT = 200`, in DINT's shape with their own DataType | `src/l5x/index.ts` intTag | Import; the two tags show their type and value |
| T14 | A string type: `<DataType Name="STR_16" Family="StringFamily">` (LEN, DATA SINT[16]); a tag, an array and a structure member of it, L5K padded to 16, Decorated DATA carrying `STR_16` | `src/l5x/structs.ts` dataTypeLines | Data Types → Strings shows STR_16 (16); `label` = Feed pump, `names[1]` = Mixer, `st1.name` = S-01 |
| T15 | A MESSAGE tag with its setup: `<Data Format="Message"><MessageParameters MessageType="CIP Generic" …/>` (the shape of LogixLibraries' own) | `src/l5x/index.ts` messageTag | Open `ident_msg`'s configuration: CIP Generic, service 0E, class 1, instance 1, attribute 1, destination `vendor` |
| T16 | An AOI with alias parameters (`Inp` for the local `Inputs`, `Inp_Stop` for its bit 2: TagType Alias, no data) and Required parameters (`Inp`, `Sts_OK`) | `src/l5x/aoi.ts` | Ilk's parameters: Inp and Inp_Stop are aliases, Inp and Sts_OK Required |
| T17 | Calls with required parameters `Ilk(ilk1,inputs_word,ok1)`, `MSG(ident_msg)`, `inputs_word.[level MOD 32] := 1;` (an indirect bit), `AND` on DINTs | (Studio itself) | Verify: 0 errors |
| T18 | Names that are qSFC keywords: the tag `Step`, Ilk's local `Init` | (Studio itself) | Verify: 0 errors |
| T19 | `ratio : LREAL` (L5K with 16 decimals); type `Flags`: `Enabled` a BIT of `Status` (Target, BitNumber; no hidden SINT), `Coils : BOOL[32]` one value per element in the L5K (`2#0,2#0,2#0,2#1,…`) | `src/l5x/structs.ts` | `ratio` = 0.333333333333; Data Types → Flags shows Enabled as bit 0 of Status; `fl.Enabled` = 1, `fl.Coils[3]` = 1 |

## Older lines still marked UNVERIFIED in the code

Some of these may have been checked during Phase 4 (tp12, tp13, tp15): confirm, then tick.

| # | What | Where |
|---|---|---|
| ✅ O1 | Qualifier words S, R, L, D, P (`Stored`, `Reset`, `TimeLimited`, `TimeDelayed`, `Pulse`): the words of Rockwell's L5X schema since 2026-11-29 (S was `StoredUntilReset`, not a schema word: re-import tp12) | `src/l5x/index.ts` QUALIFIER_NAMES (tp12) |
| ✅ O2 | REAL tag notation (L5K `0.00000000e+000`, Decorated `Float`): the same notation as Studio's own exports (STATION2_MainProgram, tp17_aoi_machine), 2026-11-30 | `src/l5x/index.ts` realTag |
| ✅ O3 | ST routine format (`<STContent>`) | `src/l5x/index.ts` stRoutine (tp08) |
| ✅ O4 | Program `<Description>`: shown in Program Properties (2026-11-30) | `src/l5x/index.ts` programDescription (tp13) |
| ✅ O5 | `<Description>` inside an alias tag; module context entries: imported; once `valve` was remapped to a real slot, Verify passed, and Studio's export of it read back into qSFC (2026-11-30) | `src/l5x/index.ts` aliasTag, moduleLines (tp13) |
| ✅ O6 | Height of a multi-line transition condition: tp13's two-line condition drawn on its two rows, clear of the wire below (2026-11-30) | `src/layout/index.ts` L5X_COND_X |
| ✅ O7 | Tidy reading Stop, SbrRet, TextBox, Attachment: verified in Studio (2026-11-30); the Stop's shape is in `testpack/tp16_ladder_studio.L5X` | `src/tidy/read.ts` |
