# Fork development notes

This branch contains cumulative test revisions of node-red-contrib-ts 1.2.7. Revision numbers identify development builds, not published npm versions.

## Documentation

- [Monaco compatibility](monaco-compatibility.md)
- [Runtime lifecycle](runtime-lifecycle.md)
- [Async/await](async-await.md)
- [Strict Mode](strict-mode.md)
- [Advanced compiler options](compiler-options.md)

## Change history

| Revision | Scope |
| --- | --- |
| 1–3 | Monaco API and enum compatibility, extensionless model handling, shared settings registration and test packaging. |
| 4 | Runtime lifecycle, asynchronous close, timer cleanup and exception logging (T15.1–T15.9). |
| 5 | Context-specific TS1309 filtering (T16–T17); model disposal investigated in T18. |
| 6 | Per-node Strict Mode editor setting (T19.1–T19.13). |
| 7 | Individual compiler-option overrides, dependency controls and reset (T20.1–T20.11). |

## Building and testing

From a clean checkout, use `npm ci`, `npm run lint`, `npm run build` and `npm pack`. The cumulative CI branch also has a GitHub Actions packaging workflow. Export affected test nodes and back up your installation before replacing the module. Avoid replacing a production installation just to test a development build. Keep the known-good package available for rollback.

Manual verification has been performed on Node-RED 5.0.9 in Home Assistant. Builds use Node.js 22 in CI. The test record does not establish compatibility across all supported versions. The existing console clipboard failure under an insecure HTTP origin was diagnosed separately; it is not a compiler-option feature.

## Remaining work

- Resolve npm declaration files and transitive dependencies in Monaco, including packages such as Zod.
- Shared type declarations and shared TypeScript modules.
- Full semantic validation before deployment, including consistent compiler settings.
- Automated regression tests and broader version compatibility.
- Consider a more faithful editor model of the asynchronous function wrapper and better isolation of Monaco state.

The code, user/developer documentation and tests should be updated together. Keep manual and automated results clearly distinguished and record known limitations. Do not mark planned features as implemented.
