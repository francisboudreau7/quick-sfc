# Studio checks to do

What qSFC writes or reads that has not been imported into Studio 5000 yet. Phases 1 to 5 are
verified. **Phase 6 is one session (S1): import one file, look, Verify, export it back.** Tick a
line (and remove `UNVERIFIED` / `[Verify]` from the code) once Studio confirms it.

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

## Phase 6 · session S1: one import, one export (gathered 2026-12-16)

Everything Phase 6 (6a to 6e) writes or reads that Studio hasn't seen yet, in **one file**:
**testpack/tp25_phase6.L5X** (from `tp25_phase6.qsfc`). It holds what tp18 to tp24 test, plus the
6c and 6d points. Keep tp18 to tp24 only to narrow down an import error to one area.

### 1. Prepare the project (once)

1. A new project with a **CompactLogix 5370** controller on a 1769 bus (for example 1769-L33ER), v32 or newer. Note the version.
2. I/O Configuration → 1769 Bus: add a **1769-IQ16** in **slot 1** named **Discrete_IO**, and a **1769-OW8** in **slot 2** named **Relays**.
3. Save the project (a bad L5X can crash Studio, L5X_GUIDE §9).

### 2. Import, then Verify

MainTask → Add → **Import Program…** → `tp25_phase6.L5X` → OK (accept the defaults). Then right-click the program → **Verify**.
Report the import messages and the Verify errors **verbatim** (or a screenshot). Expected: 0 errors; F7 is a question.

### 3. Look at the data (the Program Tags, Data Types, Add-On Instructions)

| # | Where | Expected |
|---|---|---|
| M1 | Import dialog / messages | The references to **Discrete_IO** and **Relays** resolve to the project's cards: no "module not found" |
| M2 | Verify | `start_btn`, `stop_btn` (Local:1:I.Data.0, .1) and `lamp` (Local:2:O.Data.3) resolve: no "target of this alias was not found" |
| T1 | Tags | `small` SINT −5, `medium` INT 32000, `big` DINT 100000, `huge` LINT 5000000000 |
| T4 | Tags | `recipe` = Batch A, `note` = Operator's note, `message` empty |
| T7 | Tags | `counts[0]` 31, `counts[4]` −2; `levels[1]` 2.5; `flags[0]`, `flags[3]` 1; `names[1]` Batch B; `timers[1].PRE` 3000 |
| T10 | Data Types → User-Defined | **Pump** (running, ready, speed, faults[4], name, start_t, with descriptions) and **Line** (pumps[2] of Pump, count) |
| T11 | Tags | `p1`: ready 1, speed 1500, faults[2] 7, name P-101, start_t.PRE 3000; `line1`: pumps[1].speed 20, pumps[1].name P-202, count 2 |
| A1 | Add-On Instructions | **Seal** (rev 1.2, ladder; Starts InOut; locals Was, T), **Scale** (ST; Span default 100.0), **Many**, **Ilk** (rev 1.1) |
| A2 | Tags | `m1.EnableIn` 1; `lvl.Span` 250; `pumps` 2 elements; Seal's local `T` PRE 3000 |
| A5 | Tags | `mb` (35 BOOLs: 32 inputs, Any, EnableIn, EnableOut; two DINTs in its data): `mb.b01` 1, `mb.b31` 1, `mb.EnableIn` 1, the other b's 0 |
| T13 | Tags | `ucounts` UDINT 4000000000; `level` USINT 200 |
| T14 | Data Types → Strings | **STR_16** (16); `label` Feed pump, `snames[1]` Mixer, `st1.name` S-01 |
| T15 | `ident_msg` → Configure | CIP Generic, service 0E, class 1, instance 1, attribute 1, destination `vendor` |
| T16 | Ilk's parameters | Inp and Inp_Stop are aliases (of Inputs, Inputs.2); Inp and Sts_OK are Required |
| T19 | Tags, Data Types | `lratio` LREAL 0.333333333333; **Flags**: Enabled = bit 0 of Status, Coils BOOL[32]; `fl.Enabled` 1, `fl.Coils[3]` 1 |
| T20 | `blank_msg` | Imported, with an empty (unconfigured) message setup |
| F1 | Tags | `ft` FBD_TIMER: PRE 2000, EnableIn 1 |
| F2 | Tags | `ft_r` FBD_TIMER: PRE 1000, **Reset 1** (the bit qSFC puts in its L5K) |
| F3 | Tags | `fc` FBD_COUNTER PRE 10, `fo` FBD_ONESHOT: both imported from Decorated data only (no L5K) |

**Verify alone answers:** T2 (INT, SINT, LINT in ST and MOV), T5 (`recipe.LEN`, STRING compare), T8 (array elements in ladder), T12 (members in ladder and CPT), A3 (AOI calls), T17 (required parameters, MSG, indirect bit, AND on DINTs), T18 (`Step`, `Init` as names), **F4** (the 13 ST functions, routine `stmts`), **F5** (CPT's SQR, TRN, ACS, ASN, ATN, rung 6 of `lines`), **F6** (FOR / EXIT / WHILE / REPEAT / CASE ranges / `RETURN;`). **F7:** `w := 40000;` on an INT: Verify error, warning, or nothing? (qSFC warns W405.)

### 4. Export it back (answers the "read back" checks)

File → **Save As…** → type **.L5X** (the whole project) → send me the file. With it I check, without you:
T3, T6, T9 (integers, strings, arrays come back as written), A4 (AOIs, instances, calls), **M3** (a controller export's cards import as `module` lines), **F8** (Studio's own L5K for FBD_TIMER, FBD_COUNTER, FBD_ONESHOT, and their member order).

### 5. Only if you can run it (a controller or an emulator)

Go online, set the program running, then read:
| # | Tag | Question |
|---|---|---|
| R1 | `passes` | 3 (FOR reads its end value once) or 5 (re-reads `lim`)? qSFC assumes 3. |
| R2 | `root` | SQRT(−4.0): 2.0 (qSFC's guess), NaN, or a fault? |
| R3 | `quot`, `rquot`, controller faults | `quot` 7 and `rquot` +Inf, with a minor fault type 4 code 4 (qSFC's model, from Rockwell's DIV / MOD help)? |
| R4 | `half` | TRUNC(7.5) / 2: 3.0 (TRUNC gives a whole number, qSFC's guess) or 3.5? |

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
