# Fork development notes

This branch contains cumulative test revisions of node-red-contrib-ts 1.2.7. Revision numbers identify development builds, not published npm versions.

## Documentation

- [Monaco compatibility](monaco-compatibility.md)
- [Runtime lifecycle](runtime-lifecycle.md)
- [Async/await](async-await.md)
- [Strict Mode](strict-mode.md)
- [Advanced compiler options](compiler-options.md)
- [Local npm declaration loading](external-modules.md)
- [Optional ESLint diagnostics](eslint.md)

## Change history

| Revision | Scope |
| --- | --- |
| 1–3 | Monaco API and enum compatibility, extensionless model handling, shared settings registration and test packaging. |
| 4 | Runtime lifecycle, asynchronous close, timer cleanup and exception logging (T15.1–T15.9). |
| 5 | Context-specific TS1309 filtering (T16–T17); model disposal investigated in T18. |
| 6 | Per-node Strict Mode editor setting (T19.1–T19.13). |
| 7 | Individual compiler-option overrides, dependency controls and reset (T20.1–T20.11). |
| 8 (development) | Local npm declaration API and editor registration; T22.1–T22.6 passed, T22.7 identified split package roots in Home Assistant. |
| 8.1 (development) | Explicit NODE_PATH roots, package precedence, cache directory identities, and native module request filtering; automated endpoint tests and manual T22.1–T22.10 passed. |
| 8.2 (development) | Dependency hygiene: remove npm-run-all and its transitive dependencies, update the Node-RED utility declarations to eliminate the JSONata dependency, repair development watch scripts, and require dependency audits in CI. Runtime and editor source are unchanged. |
| 9 (development) | Pin the server-side TypeScript compiler to 6.0.3, preserve expression-only transpilation, and add automated runtime lifecycle tests for both VM modes. Monaco's embedded compiler remains unchanged. |
| 10 (development) | Opt-in syntax-based ESLint, five editor severity levels, independent markers, authenticated diagnostics endpoint and editor lifecycle tests. |
| 11 (development) | Opt-in type-aware Promise/await lint rules, virtual TypeScript Program in a bounded worker, and severity glyphs. |
| 12 (development) | Per-node Show ESLint icons preference, default On; toggle presentation without re-linting. |
| 13 (development) | Five additional optional type-aware ESLint rules, default Off, and explicit strictNullChecks prerequisite. |

## Building and testing

From a clean checkout, use `npm ci`, `npm run lint`, `npm run build` and `npm pack`. The cumulative CI branch also has a GitHub Actions packaging workflow. Export affected test nodes and back up your installation before replacing the module. Avoid replacing a production installation just to test a development build. Keep the known-good package available for rollback.

Manual verification has been performed on Node-RED 5.0.9 in Home Assistant. Builds use Node.js 22 in CI. The test record does not establish compatibility across all supported versions. The existing console clipboard failure under an insecure HTTP origin was diagnosed separately; it is not a compiler-option feature.

## Revision 8.1 manual regression record

Completed on 2026-12-21 against Node-RED 5.0.9, Node.js 24.22.1 and runtime TypeScript 5.9.3 in Home Assistant. Installing a new test build with the same npm version required a Node-RED restart before the new resolver was active. The resolver then found the declarations in both the user directory and NODE_PATH.

| Test | Result |
| --- | --- |
| T22.1–T22.6 | PASS: Zod 4.6.7; 95 declarations plus manifest; expected diagnostics, runtime parsing, refresh and editor cleanup. |
| T22.7c–d | PASS: Lodash 4.18.1 with @types/lodash 4.17.28 under /opt/node_modules; all four expected diagnostics, correct chunk/map/sum results at runtime. |
| T22.8a–b | PASS: @preact/signals-core 1.15.0; four expected diagnostics, read-only computed value, signal/computed/effect/dispose behavior (history [4, 6, 10], final computed value 14). |
| T22.9a | PASS: five editor open/close cycles; 113 module files and five Monaco models while open, zero registered extra libs and models after closing. |
| T22.9b | PASS: five successive refreshes; unchanged 113 module files, 124 extra libs and five models. |
| T22.9c | PASS: switching between a node with three configured npm modules and a node without them restored 113/0/113 module files, without cross-node retention. |
| T22.10a–b | PASS: combined Zod/Lodash/Signals runtime, strict null checks, implicit any, unchecked indexing, exact optional properties and type inference; five expected errors. |
| T22.10c | PASS: Node.js path module typing and runtime path joining. |

During some editor openings the total extra-lib count was 125 instead of 124; the 113 npm files and five models were unchanged, and the extra lib did not accumulate. The identity of that transient non-module entry was not established. These counts verify editor registration/disposal, not a full JavaScript heap or RAM profile.

## Revision 8.2 dependency hygiene

- The previous lockfile reported seven vulnerable development packages in npm audit (three critical, three high, one moderate; none in production).
- Removed npm-run-all and its obsolete dependency tree, and updated the transitive @types/node-red__util from 1.3.8 to 5.0.1. The updated declaration package no longer requires JSONata. The production TypeScript dependency range and its locked version (5.9.2) are unchanged.
- The new lockfile audit on 2026-12-21 reported zero known vulnerabilities both with and without development dependencies; the total dependency count fell from 185 to 51. This does not establish that the package is free of all security issues.
- Local Node.js 24.24.0 verification: npm ci, tsc, normal build, nine endpoint regression tests, development watch rebuild and termination, and byte comparison of the normal server/editor bundles against the previous build configuration after normalizing the timestamp all passed.
- CI packaging passed (nine tests, zero known audit vulnerabilities, ClamAV scanned 30 files with zero detections). Home Assistant T23.1 passed on 2026-12-22 following installation and restart: 113 declaration/manifest files, combined Zod/Lodash/Signals/path execution, total 15, and build date 2026-12-21T22:57:29.059Z.

## Revision 9 TypeScript compatibility

- On 2026-12-22 the latest stable npm TypeScript release was 7.1.2. The new native compiler has a different API, so adopting it would require migrating the transpiler and restricted declaration-resolution host. TypeScript 6.0.3 retains the API needed by this project and is within the officially supported typescript-eslint range (>=4.8.4 <6.1.0 at the time of this decision).
- Pin the server compiler to 6.0.3 rather than allowing npm to select an incompatible major version. The embedded Monaco TypeScript version in Node-RED 5.0.9 was measured as 5.9.3. We do not replace Node-RED's editor or worker. Editor diagnostics therefore remain on 5.9.3; TypeScript 6-only behavior is not guaranteed to match between editor and runtime.
- TypeScript 6 adds a strict-mode prologue to the transpiled async IIFE by default. The non-VM evaluator expects the output to be an expression. Explicitly set alwaysStrict:false in the transpiler to preserve the existing runtime behavior. This is separate from the editor's per-node Strict Mode controls.
- Local Node.js 24.24.0 verification: TypeScript 6.0.3 build/lint, nine existing declaration API tests, two new runtime tests (async input and lifecycle in both VM modes), zero known vulnerabilities in full and production audits, and a real-package integration probe with 113 declaration/manifest files and successful Zod/Lodash/Signals/path execution in both VM modes. The probe used the split local and NODE_PATH installation layout. Manual Home Assistant verification T24.1 and T24.2 passed on 2026-12-22: backend 6.0.3, editor 5.9.3, 113 declaration/manifest files and successful combined execution in both VM modes (quantity 15, path /config/inventory, build date 2026-12-22T19:50:12.649Z).
- References: https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/ and https://typescript-eslint.io/users/dependency-versions/.

## Revision 10 local verification

- 2026-12-22: build, TypeScript checking, 21 automated tests (11 earlier tests, seven ESLint endpoint tests and three mock editor tests), archive creation and generated editor JavaScript syntax check passed. Full and production npm audits reported zero known vulnerabilities. ESLint introduces optional dependencies; total lockfile audit dependency count increased from 51 to 146.
- The published Node-RED 5.0.9 editor client filters getAnnotations() by the model language owner (or embedded markers); our separate ESLint marker owner is not included. The admin API parses JSON request bodies before the registered route. This is a source inspection, not a live Home Assistant integration test.
- GitHub CI run 51158363264 passed: 21/21 tests, zero known audit vulnerabilities, ClamAV 1.5.5 scanned 37 archive/extracted files with zero detections. Manual Home Assistant T25.1–T25.5 passed on 2026-12-22: all five levels, independent TS2322, all three executable tabs with async/await, 5/6 -> 0/0 -> 5/6 model/ESLint marker cleanup and restoration, and combined Zod/Lodash/Signals/path execution with ESLint enabled in both VM modes. Monaco intentionally draws native Hint markers on the first two characters. Native diagnostic hover did not show severity icons. The VM label describes a separate JavaScript context, not a security sandbox; runtime VM behavior unchanged.

## Revision 11 local verification

- 2026-12-22: build, TypeScript checking, 27 automated tests and both npm audits passed. The real Zod/Lodash/Signals/path probe using split module roots and strict overrides reported exactly the floating Zod parseAsync and unnecessary await on synchronous parse. Typed analysis ran in its worker; the probe completed in about 2.4 s locally.
- The package contains the separate lint-worker.js entry; the generated editor JS parses. The pinned @types/node dependency is optional; if npm omits it and resolves an unrelated version through NODE_PATH instead, typed analysis explicitly reports missing Node.js declarations rather than silently using that version. No new lockfile package entries were added; two existing declaration packages moved from dev-only to dev/optional. A clean archive install with --omit=dev installed @types/node 24.3.0 and successfully ran both typed rules; the earlier offline install highlighted the optional-package omission case.
- GitHub CI run 51166113661 passed: 27/27 tests, zero known audit vulnerabilities, ClamAV 1.5.5 scanned 40 files with zero detections. Manual Home Assistant T26.1–T26.7 passed: all four severity glyphs visible, both typed Promise rules, Zod async/sync and Lodash/Signals/path inference, changed custom Declare type updates the diagnostic automatically, native fs/promises and path types, 5/6/4 → 0/0/0 → 5/6/4 models/ESLint markers/rendered glyphs, and both VM modes return {total:20,path:"/config/inventory",status:"SUCCESS"}. The opening transient 5/0/0 is expected before analysis completes. No conclusive timing or memory profile was measured.

## Revision 12 local verification

- `lintShowIcons` is a new boolean editor property defaulting to true, including for existing nodes with no value. Its Setup checkbox is adjacent to Enable ESLint. It affects only ESLint gutter glyphs, never marker ownership, severity, rule selection or runtime. The original glyph margin is respected, and changing the checkbox requires no lint request, even with an in-flight typed result. The layout uses the existing label column and a 44px inter-option gap, wrapping on narrow panels.
- Build, tsc, 29 automated tests and both npm audits passed locally. No backend, dependency, compiler or runtime changes. GitHub CI run 51178272448 passed: 29/29 tests, zero known audit vulnerabilities, ClamAV 1.5.5 scanned 40 files with zero detections.
- Manual Home Assistant T27.1–T27.6 passed on 2026-12-22: checkbox spacing and default On confirmed, icon-only toggling, saved per-node preference, all four ESLint/icon combinations, 6/5/2 → 0/0/0 → 5/5/3 models/ESLint markers/rendered glyphs, and both VM modes return {total:20,path:"/config/inventory",status:"SUCCESS"}. Rendered glyph counts may depend on the visible tab/lines; the first model count differs from the reopened count for an undetermined reason. All three counts were zero on close. No memory/timing conclusion is drawn from these counts.

## Revision 13 local verification

- Five type-aware rules are added to the existing finite allowlist and worker detection. All default Off, including legacy configurations, and Reset restores the previous defaults. No additional dependencies or runtime changes.
- The effective strictNullChecks compiler option is required by no-unnecessary-condition. If disabled, only this rule is skipped rather than suppressing the entire typed analysis. The endpoint and editor show the prerequisite; the selected severity is retained. The other rules still run. Unsafe access/assignment findings are advisory and may include dynamically typed Node-RED message/context data or unresolved declarations. Prefer validating/narrowing unknown data rather than casting to silence rules.
- Build, tsc, 34 automated tests, generated editor JavaScript syntax check, archive creation and both npm audits (zero known vulnerabilities) passed locally. The real Zod 4.6.7/Lodash 4.18.1/@types/lodash 4.17.28/Signals 1.15.0/path probe with split local and NODE_PATH roots returned exactly five intended findings, no findings on validated schema/synchronous library operations, and a complete typed status in approximately 2.4 s locally. The test libraries were installed in a temporary directory, not added to this package's dependencies. Home Assistant performance and manual integration are not yet verified (T28).

## Remaining work

- Evaluate a future TypeScript 7 migration separately, once the new API and tooling ecosystem are compatible.
- Do not make `@preact/signals-core` a mandatory dependency of the node; evaluate signals, computed values, effects, and cleanup in future flow services.
- Manually verify revision 13 in Home Assistant: see [ESLint test plan](eslint.md). Future work includes additional presets, SonarJS (including licensing and duplicate diagnostics), and explicit safe code actions. Keep deployment enforcement opt-in and separate from transpilation.
- Shared type declarations and shared TypeScript modules.
- Full semantic validation before deployment, including consistent compiler settings.
- Automated regression tests and broader version compatibility.
- Consider a more faithful editor model of the asynchronous function wrapper and better isolation of Monaco state.

The code, user/developer documentation and tests should be updated together. Keep manual and automated results clearly distinguished and record known limitations. Do not mark planned features as implemented.
