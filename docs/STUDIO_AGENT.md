# Brief for a Claude Code agent: run the Studio 5000 checks automatically

You are running on a Windows PC that has **Studio 5000 Logix Designer** installed (and licensed).
Your job: set up what is missing, then check, with Studio itself, that the L5X files written by
**QuickSFC** import, verify and come back unchanged, and report the results. Work step by step and
tell the user what you are doing; ask before anything in **Rules** that says "ask".

## What QuickSFC is

QuickSFC (qSFC) is a text language for IEC 61131-3 SFC charts, ST routines and ladder routines. It
draws a live diagram and exports **L5X** for Studio 5000; it also imports L5X back to text.

- Repo (public): https://github.com/francisboudreau7/quick-sfc, branch **`v2`**
- CLI (from the repo root, after `npm ci`):
  - `npx tsx src/cli/main.ts export <file.qsfc> -o <out.L5X> [--version 32.01]`
  - `npx tsx src/cli/main.ts import <in.L5X> -o <out.qsfc> [--program NAME]`
  - `npx tsx src/cli/main.ts show <file.qsfc>` (the expected diagram, as text)
- `testpack/tpNN_*.qsfc` / `.L5X` / `.diagram.txt`: one test program per file. Each `.L5X` is a
  **Program** export (`TargetType="Program"`), made by `export` with SoftwareRevision 32.01.
- `testpack/README.md`: what each pack covers and what a human would look at.
- `docs/STUDIO_CHECKS.md`: **the list to settle**: L1–L11 (ladder) and O1–O7 (older lines).
- `L5X_GUIDE.md` (repo root), `docs/SPEC.md`: the L5X format notes and the language.

## Rules

- **Offline only.** Never go online, download to, or upload from a real controller. Logix Echo
  (an emulated controller) is allowed only if it is installed and the user says yes.
- **Never touch the user's own projects.** Work in a new folder, e.g. `C:\qsfc-studio\`, on
  copies of a blank project. Keep the blank project itself unchanged.
- **Ask before installing software** (Node, Python, the SDK) and before any download.
- **Rockwell downloads need the user's Rockwell account**: never sign in for them. Ask the user
  to download and install the Logix Designer SDK themselves and tell you where it is.
- **A bad L5X has crashed Studio before.** Run each import in its own process with a timeout
  (e.g. 5 min); on a hang, kill it, record "crash/hang" for that pack and go on with the next.
- **Don't change QuickSFC's code** (`src/`, `app/`) unless the user asks. You may add the test
  script and its README (below). Commit on a new branch `studio-check`; ask before pushing.

## 1. Set up

1. **Git**: clone the repo, `git checkout v2`.
2. **Node**: the version in `.node-version` (24.x). Use fnm or nvm-windows if present; otherwise
   ask to install fnm (`winget install Schniz.fnm`). Then `npm ci` and `npm test`: all tests
   must pass before you start (if not, stop and report).
3. **Studio**: note the installed Logix Designer version(s) (e.g. from
   `C:\Program Files (x86)\Rockwell Software\Studio 5000\` or Programs and Features).
4. **Logix Designer SDK** (Rockwell's API to drive Logix Designer: open a project, import,
   build, save as L5X). Look for it first (Programs and Features, `C:\Program Files*\Rockwell*`,
   `pip list`, NuGet caches). If absent, ask the user to install it from Rockwell (it needs the
   Studio license on this PC). Check its supported Studio versions against step 3.
   - It has a C# API and, in recent releases, a Python one. Use the one installed; prefer Python.
   - **Read its installed documentation and examples before writing code.** Don't guess
     function names: list the real ones for: open a project, import an L5X (program / partial),
     build or verify, save as L5X (or export), close. Write them down in the script's README.
5. **A blank project**: ask the user for a blank `.ACD` (CompactLogix, the Studio version from
   step 3, nothing in it but MainTask / MainProgram), unless the SDK can create one. Store it
   as `C:\qsfc-studio\blank.ACD` and never modify it.
6. If Studio's version is not 32: regenerate the packs for it into the work folder
   (`export testpack/tpNN.qsfc -o C:\qsfc-studio\packs\tpNN.L5X --version <XX.YY>`) and say so
   in the report. Otherwise use the committed `testpack/*.L5X`.

## 2. The test script

Write `scripts/studio-check/` (e.g. `studio_check.py` and a README). For **each** `testpack/tpNN_*.L5X`:

1. Copy `blank.ACD` to `work\tpNN.ACD`.
2. **Import** the pack as a program into MainTask (as "Import Program…" would). Record success,
   errors and warnings verbatim.
3. **Verify / build** the project. Record errors and warnings verbatim.
4. **Save as L5X**: `work\tpNN.studio.L5X` (Studio's own export of the whole project).
5. **Compare** Studio's export with the pack (parse the XML; ignore order of attributes, ExportDate,
   and things Studio adds). For the pack's program, check:
   - tags: same names, types, and values (TIMER / COUNTER PRE, REAL values, descriptions, aliases);
   - ladder routines: same rung count, each rung's `<Text>` (spaces ignored) and `<Comment>`
     (line breaks included);
   - SFC routines: same steps, transitions, conditions, actions and qualifiers, and the same X/Y
     of every element (the layout must not move);
   - ST routines: same lines; program description; which routine is Main.
6. **Round trip (L11)**: `import work\tpNN.studio.L5X --program <program>` → `work\tpNN.back.qsfc`,
   then `export` it → `work\tpNN.back.L5X`. Import that into a fresh copy of `blank.ACD`, verify,
   and compare as in step 5. Also compare `tpNN.back.qsfc` with the pack's `.qsfc` and list the differences
   (formatting alone is fine; meaning must match).
7. Write per pack: `results\tpNN.json` (all of the above) and keep Studio's files.

Then write `results\REPORT.md`: one table row per pack (import / verify / compare / round trip:
OK or what failed), then each **STUDIO_CHECKS** line (L1–L11, O1–O7) with **confirmed**,
**failed (why, evidence)** or **needs a human** (what to look at). Things only a person can judge
from the drawing (e.g. L7 "drawing matches", SFC layout readability) are "needs a human": if
the SDK or a screenshot can't show it, say so; don't guess.

## 3. Hand back

- Show the user `REPORT.md`; send the per-pack failures with the exact Studio messages.
- If everything for a STUDIO_CHECKS line is confirmed, propose ticking it (and, in a later change
  the user approves, removing its `UNVERIFIED` mark in the code: `grep -rn UNVERIFIED src`).
- Commit the script (not the `work`/`results` folders, nor any `.ACD`) on `studio-check`; ask
  before pushing. The results go back to the QuickSFC developer as they are.
- Keep it re-runnable: one command runs every pack and rewrites the report, so it can be run
  again after each QuickSFC phase.
