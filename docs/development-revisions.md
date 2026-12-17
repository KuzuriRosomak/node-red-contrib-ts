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
| 8.1 (development) | Explicit NODE_PATH roots, package precedence, cache directory identities, and native module request filtering; regression tests added, manual retest pending. |

## Building and testing

From a clean checkout, use `npm ci`, `npm run lint`, `npm run build` and `npm pack`. The cumulative CI branch also has a GitHub Actions packaging workflow. Export affected test nodes and back up your installation before replacing the module. Avoid replacing a production installation just to test a development build. Keep the known-good package available for rollback.

Manual verification has been performed on Node-RED 5.0.9 in Home Assistant. Builds use Node.js 22 in CI. The test record does not establish compatibility across all supported versions. The existing console clipboard failure under an insecure HTTP origin was diagnosed separately; it is not a compiler-option feature.

## Remaining work

- Revision 8: resolve locally installed npm declaration files and their transitive dependencies in Monaco (BUG-06). The manual proof of concept on Node-RED 5.0.9 and TypeScript 5.9.3 resolved 95 Zod 4.6.7 declaration files, loaded them with package.json in Monaco, and produced all seven expected diagnostics. The temporary probe context was removed. Initial API, authorization, filesystem boundaries, caching and editor lifecycle integration have been implemented. Initial automated endpoint tests passed; manual T22.1–T22.6 passed. T22.7 identified declarations installed via NODE_PATH outside userDir. Revision 8.1 adds support for explicitly configured roots and filters native npm type requests. Automated and manual retests of 8.1 are pending.
- Test scoped packages, including `@preact/signals-core`, as external modules; evaluate signals, computed values, effects, and cleanup in future flow services. Do not make this optional application library a mandatory dependency of the node without a separate design decision.
- Evaluate a separate upgrade to the latest compatible stable TypeScript release. Verify runtime Node.js requirements, Monaco's embedded TypeScript version, npm declaration compatibility and typescript-eslint support before changing dependencies.
- Evaluate optional ESLint integration with typescript-eslint and eslint-plugin-sonarjs as a separate feature. Preserve original rule identifiers and present source, severity and rule ID; support Off, Hint, Information, Warning and Error in the editor presentation layer, with lint-rule severity mapping and independent SonarJS configuration. Consider licensing and duplicate diagnostics. Design: server-side linting of virtual async node bodies, independent per-node enablement and rule severity, recommended/strict presets, separate Monaco markers, debounced requests and stale-result handling. Start with syntax-based rules; add typed linting using a consistent TypeScript program and resolved module declarations. Consider explicit code actions and safe autofix after diagnostics are stable. Keep linting separate from runtime transpilation and make any deployment enforcement opt-in. Check supported Node.js, ESLint and TypeScript versions and add regression tests before release. See https://eslint.org/docs/latest/integrate/nodejs-api and https://typescript-eslint.io/getting-started/typed-linting/.
- Shared type declarations and shared TypeScript modules.
- Full semantic validation before deployment, including consistent compiler settings.
- Automated regression tests and broader version compatibility.
- Consider a more faithful editor model of the asynchronous function wrapper and better isolation of Monaco state.

The code, user/developer documentation and tests should be updated together. Keep manual and automated results clearly distinguished and record known limitations. Do not mark planned features as implemented.
