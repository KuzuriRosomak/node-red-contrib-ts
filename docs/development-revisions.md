# Fork development notes

This branch contains cumulative test revisions of node-red-contrib-ts 1.2.7. Revision numbers identify development builds, not published npm versions.

## Documentation

- [Monaco compatibility](monaco-compatibility.md)
- [Runtime lifecycle](runtime-lifecycle.md)
- [Async/await](async-await.md)
- [Strict Mode](strict-mode.md)
- [Advanced compiler options](compiler-options.md)
- [Local npm declaration loading](external-modules.md)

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
- CI packaging and Home Assistant regression verification of the new archive are separate checks. Do not mark the new archive as manually verified until tested after installation and restart.

## Remaining work

- Verify the revision 8.2 archive in Home Assistant; restart Node-RED and perform a focused regression of the tested 8.1 features. Do not make `@preact/signals-core` a mandatory dependency of the node; evaluate signals, computed values, effects, and cleanup in future flow services.
- Evaluate a separate upgrade to the latest compatible stable TypeScript release. Verify runtime Node.js requirements, Monaco's embedded TypeScript version, npm declaration compatibility and typescript-eslint support before changing dependencies.
- Evaluate optional ESLint integration with typescript-eslint and eslint-plugin-sonarjs as a separate feature. Preserve original rule identifiers and present source, severity and rule ID; support Off, Hint, Information, Warning and Error in the editor presentation layer, with lint-rule severity mapping and independent SonarJS configuration. Consider licensing and duplicate diagnostics. Design: server-side linting of virtual async node bodies, independent per-node enablement and rule severity, recommended/strict presets, separate Monaco markers, debounced requests and stale-result handling. Start with syntax-based rules; add typed linting using a consistent TypeScript program and resolved module declarations. Consider explicit code actions and safe autofix after diagnostics are stable. Keep linting separate from runtime transpilation and make any deployment enforcement opt-in. Check supported Node.js, ESLint and TypeScript versions and add regression tests before release. See https://eslint.org/docs/latest/integrate/nodejs-api and https://typescript-eslint.io/getting-started/typed-linting/.
- Shared type declarations and shared TypeScript modules.
- Full semantic validation before deployment, including consistent compiler settings.
- Automated regression tests and broader version compatibility.
- Consider a more faithful editor model of the asynchronous function wrapper and better isolation of Monaco state.

The code, user/developer documentation and tests should be updated together. Keep manual and automated results clearly distinguished and record known limitations. Do not mark planned features as implemented.
