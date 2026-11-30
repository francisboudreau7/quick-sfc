# QuickSFC

QuickSFC (qSFC) is a text language for IEC 61131-3 Sequential Function Charts, with ST and
ladder routines. It draws the diagram live as you type, simulates the program, and converts to
and from L5X files for Studio 5000 Logix Designer. The app is a single HTML file that works
offline: nothing you type leaves your computer.

- Language: [docs/SPEC.md](docs/SPEC.md) · cheat sheet: [docs/cheatsheet.html](docs/cheatsheet.html)
- Build the app: `npm ci`, then `npm run build:app` → `dist/QuickSFC.html`
- Command line: `npx tsx src/cli/main.ts check | export | show | tidy | import …`
- Tests: `npm test` (unit, golden snapshots), `npm run typecheck`, `npm run coverage`; Studio test packs: [testpack/README.md](testpack/README.md)
- UI tests: `npm run test:e2e` builds the app and drives it in a headless Chromium ([test/ui](test/ui)); the first time, `npx playwright install chromium`. `npx playwright test --headed` shows the browser, `--ui` steps through, `npx playwright show-trace <test/ui/results/…/trace.zip>` replays a failure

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
