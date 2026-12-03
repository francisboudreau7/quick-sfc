# QuickSFC

**Write a sequence in plain text, see the SFC drawn as you type, simulate it, and import it into
Studio 5000.**

**[▶ Try it in your browser](https://francisboudreau7.github.io/quick-sfc/)** · no install, works offline · [cheat sheet](https://francisboudreau7.github.io/quick-sfc/cheatsheet.html) · [language reference](docs/SPEC.md)

![The juice plant example: qSFC text on the left, the Sequential Function Chart drawn live on the right](docs/screenshots/editor.png)

QuickSFC (qSFC) is a text language for IEC 61131-3 Sequential Function Charts, with Structured
Text and ladder routines. Instead of placing steps, transitions and branches one by one with the
mouse, you write a few lines and the chart draws itself. The program can be simulated in the
browser, then exported as an L5X file and imported into Studio 5000 Logix Designer. Existing Studio
programs can be opened the other way too.

The app is a single HTML file: nothing you type leaves your computer.

## Main features

### Write the chart, see the diagram

Steps, transitions, parallel and selection branches, jumps, timers and action qualifiers
(N, S, R, L, D, P…) are written as text. The diagram updates live, and clicking an element jumps
to its line. Mistakes are listed in the Problems panel with a quick fix when there is one.

### Simulate before going to the PLC

![Simulation: active step in green, live values in the code, inputs and outputs on the right, a trace of each transition at the bottom](docs/screenshots/simulation.png)

The simulator runs the SFC, ST and ladder routines scan by scan. Inputs can be switched by a click,
the active steps light up, values show next to the code, and the trace lists each transition that
fired. The included **juice plant** example (Examples → A whole plant) runs a complete production
line: batch kitchen, pasteurizer and bottling line, with faults, an emergency stop and a counter.

### Ladder and Studio 5000 import

![A Studio 5000 L5X imported: ladder rungs with a seal-in, a TON timer, a CTU counter and an output branch](docs/screenshots/ladder.png)

File → Import opens a Studio 5000 L5X program as qSFC text, with its ladder rungs drawn. Supported
elements include timers, counters, Add-On Instructions, UDTs, arrays and strings.

### Export to Studio 5000, and tidy messy charts

File → Export → Studio 5000 L5X writes a program ready for *Import Program* in Logix Designer.
**Tidy** cleans up the layout of an SFC drawn by hand in Studio. It only moves the positions;
links, actions, conditions and tags stay the same.

![Tidy: a hand-drawn Studio 5000 SFC before and after](docs/screenshots/tidy.png)

## How it was tested

- **24 Studio test programs** ([testpack/](testpack/README.md)) exported by QuickSFC and imported
  into Studio 5000 to check that it accepts them and that the diagrams match.
- **More than 3,000 automated tests** (parser, layout, simulator, L5X export and import, round
  trips), plus UI tests that drive the built app in a headless browser.

## For developers

- Build the app: `npm ci`, then `npm run build:app` → `dist/QuickSFC.html`
- Command line: `npx tsx src/cli/main.ts check | export | show | tidy | import …`
- Tests: `npm test` (unit, golden snapshots), `npm run typecheck`, `npm run coverage`; Studio test packs: [testpack/README.md](testpack/README.md)
- UI tests: `npm run test:e2e` builds the app and drives it in a headless Chromium ([test/ui](test/ui)); the first time, `npx playwright install chromium`. `npx playwright test --headed` shows the browser, `--ui` steps through, `npx playwright show-trace <test/ui/results/…/trace.zip>` replays a failure
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Written in TypeScript, with CodeMirror for the editor and an SVG renderer for the diagrams.

## Safety disclaimer

QuickSFC's converters (L5X export, import and tidy) and its simulator may contain errors. A file
they produce is **not guaranteed** to be correct, complete or safe, nor to give a safe `.ACD`
project once imported into Studio 5000. Always review the imported logic in Studio 5000, verify
it, and test it (offline or on an emulator first) before using it on any machine. Controlling
machinery is the responsibility of the person who commissions it. QuickSFC's simulation is an
approximation of a controller, not a replacement for testing on one.

## Trademarks

Studio 5000, Logix 5000, Logix Designer, RSLogix and Rockwell Automation are trademarks of
Rockwell Automation, Inc. QuickSFC is an independent project: it is not affiliated with,
endorsed by or sponsored by Rockwell Automation. Their names are used only to say which files
and software QuickSFC works with.

## License

MIT: see [LICENSE](LICENSE). The software is provided "as is", without warranty of any kind.
