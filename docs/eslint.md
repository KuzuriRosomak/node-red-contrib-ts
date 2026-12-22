# Optional ESLint diagnostics (revision 10)

Enable ESLint in the TypeScript node's Setup tab. It is disabled by default, including for previously exported nodes. Expand **Lint rule severity** to configure each rule or reset its defaults. The selected values are stored with that node, not in global editor settings.

| Rule | Default |
| --- | --- |
| `@typescript-eslint/no-explicit-any` | Error |
| `prefer-const` | Warning |
| `no-var` | Warning |
| `eqeqeq` | Warning |
| `no-debugger` | Warning |
| `@typescript-eslint/no-non-null-assertion` | Hint |

All rules support Off, Hint, Information, Warning and Error. ESLint itself uses the three severities 0, 1 and 2. Hint and Information are editor presentation levels: both run at ESLint severity 1, but are mapped separately to Monaco diagnostics. Each marker has an `ESLint · <severity>` source and original ESLint rule ID as its code; Monaco controls native marker formatting. Syntax errors from the ESLint parser are errors without rule IDs. TypeScript diagnostics remain independent.

Linting is advisory and does not change compiled output or intentionally block deployment. On Message, On Start and On Stop are linted as virtual async function bodies; Declare is excluded. No user source is executed, no fixes are applied, no filesystem project configuration is loaded. A fixed rule allowlist is used; inline ESLint configuration comments cannot alter the policy. The authenticated Node-RED admin endpoint requires `flows.write`. The editor waits 600 ms after an edit, cancels superseded requests, rejects stale results, and clears only its own markers when disabled or closed. The server limits a request to 64 KiB of UTF-8 code, four active requests and 200 returned diagnostics. The browser request timeout is 10 seconds; cancellation does not guarantee that already-started server work stops.

ESLint 10.17.0, typescript-eslint parser 8.77.0 and typescript-eslint plugin 8.77.0 are pinned optional dependencies. ESLint 10 declares Node.js support for ^20.19.0, ^22.13.0 or >=24.0.0. If the optional packages are unavailable, the editor shows an advisory status; TypeScript still operates. Backend TypeScript remains 6.0.3. The Node-RED Monaco compiler is not replaced. Adding these optional dependencies increases installation size and the dependency surface. This revision does not implement type-aware linting, SonarJS, SonarQube integration, autofix, full-project analysis or custom third-party plugins.

## Manual validation in Home Assistant (T25)

After installing and restarting Node-RED, export a disposable test node. Do not edit production flows for these tests.

1. T25.1: open an existing TypeScript node. Verify ESLint is disabled and the earlier TypeScript/module diagnostic tests still work. Enable ESLint in Setup.
2. T25.2: insert the following in On Message, wait for the lint response, and verify Error, Warning, Information and Hint. To test Information, set `no-debugger` to Information in Setup. Set `no-explicit-any` to Off; the ESLint marker for explicit any should disappear without suppressing TypeScript's independent diagnostics. Reset restores defaults.

   ```ts
   let quantity: any = 15;
   debugger;
   const product: { quantity: number } | undefined = { quantity: 15 };
   msg.payload = { quantity, value: product!.quantity };
   return msg;
   ```

3. T25.3: type rapidly, switch between tabs, use the expanded editor, then close and reopen. Check that lint markers correspond to the current source, not a prior tab or node. Open a node without lint and ensure no lint markers remain. Confirm an actual TypeScript error is still recognized after saving; an ESLint-only error must not be added to the existing TypeScript `noerr` check.
4. T25.4: verify On Start and On Stop support `await`; verify linting does not apply to the Declare editor. Close/reopen several times and check marker/model cleanup.
5. T25.5: run a valid combined Zod/Lodash/Signals/path test using both VM modes, with ESLint enabled and disabled. Confirm the runtime payload is unchanged.

Automated endpoint tests and mocked editor-controller lifecycle tests exercise these features locally. Exact visual formatting, real Monaco integration, and Home Assistant deployment behavior require manual verification. Do not treat the mock tests as a completed Home Assistant test run.

References: https://eslint.org/docs/latest/integrate/nodejs-api ; https://eslint.org/docs/latest/use/configure/rules ; https://typescript-eslint.io/users/dependency-versions/ .

## Revision 11: type-aware rules and gutter icons

Two opt-in rules are available under **Type-aware rules (optional)**, both Off by default to preserve Rev10 settings:

| Rule | Purpose |
| --- | --- |
| `@typescript-eslint/no-floating-promises` | Detect unhandled Promise-valued expressions. |
| `@typescript-eslint/await-thenable` | Detect awaiting a value that is not awaitable. |

ESLint diagnostics now also have a Font Awesome glyph in the editor gutter (error, warning, information, hint). The highest severity wins when several findings start on the same line. Its tooltip lists severity and original rule ID, while Monaco retains its native diagnostic hover and underline. Disabling linting or closing an editor removes only the plugin's markers and decorations and restores the original glyph margin setting.

When either typed rule is enabled, a backend TypeScript 6.0.3 Program is built from an in-memory async wrapper, a bounded declaration graph for configured module aliases, custom Declare text, fixed Node-RED-shaped globals, TypeScript standard ES2022/DOM libraries and pinned optional @types/node 24.3.0. Compiler Strict Mode and the editor's supported boolean overrides are forwarded; the virtual host cannot read arbitrary files or load tsconfig, project plugins or executable package JS. Local and NODE_PATH resolution use the existing declaration graph restrictions and configured external-module policy. Unknown or missing declarations are reported as partial typed analysis; `any` may prevent the rules from identifying a Promise. The built-in Node-RED global definitions are deliberately minimal, not a full clone of Monaco's. Native Node typings may differ from the Node-RED client. TypeScript semantic diagnostics remain editor-only.

Typed linting runs in a separate worker thread (one active per registered endpoint, bounded pending requests, 192 MiB old-generation limit, 8.5 s execution budget); a worker failure falls back to syntax-only analysis and explicitly reports typed lint unavailable. Worker cancellation is not immediate for active HTTP requests; stale browser results are discarded. Typed analysis is more CPU/memory intensive than syntax-only and may be slower on Home Assistant. The client timeout for typed checks is 25 s. No rule auto-fixes, deployment enforcement or SonarJS are included. `void` explicitly suppresses the default no-floating-promises rule but does not handle a Promise rejection; prefer await or a rejection handler.

### T26 manual test

1. Install Rev11 and restart Node-RED. Open a test node; check the two new rules default to Off and earlier ESLint rules still work. Check gutter glyphs for each severity using the T25 snippet; multiple findings on one line produce only the highest-severity glyph. Toggle lint off and compare the markers/gutter.
2. In Setup select Error for `no-floating-promises` and Warning for `await-thenable`. In On Message enter the following (do not deploy the deliberate unhandled calls):

   ```ts
   async function load(): Promise<number> { return 15; }
   load();
   await load();
   await 15;
   load().catch(e => node.warn(e));
   msg.payload = 15;
   return msg;
   ```

   Expect two typed diagnostics, one on `load()` and one on `await 15`. Wait for the worker result; Setup shows typed lint enabled. Verify that resetting the two rules to Off removes both typed diagnostics without affecting syntax rules.
3. Configure `zod`, `lodash`, `signals`, `pathLib`, and enable the typed rules again. With a Zod object schema, `schema.parseAsync(...)` without await must report a floating Promise; `await schema.parse(...)` must report await-thenable. Verify a synchronous Lodash/Signals/path operation with no await remains unmarked. Add a custom declaration `declare function example(): Promise<number>;` in Declare and call `example();` in On Message; change its return type to `number`, check that typed diagnostic disappears. Test a builtin `node:fs/promises` alias without actually executing filesystem I/O.
4. Check stale results while typing, enable/disable, all executable tabs, repeated modal opens/close, and switching between nodes. Verify prior TypeScript/module diagnostics remain intact and typed rules stay independent of execution.
5. Run the successful T25 combined test with both typed rules enabled and both VM modes. Verify normal payload and no deployment block for ESLint-only findings.

Local automated tests exercise the virtual worker, promise/non-Promise behavior, custom declarations, local and NODE_PATH package types, denied and unavailable packages, no access to arbitrary declaration files, worker fallback, separate icons, cleanup and context changes. Actual gutter rendering and responsiveness on Home Assistant still need manual verification.

## Revision 12: Show ESLint icons

A per-node **Show ESLint icons** checkbox appears beside **Enable ESLint (editor only)**. It defaults to On, including existing nodes imported from Rev11. Turning it Off removes only this package's gutter glyphs. The ESLint underlines, severity, rule ID, marker count, and TypeScript diagnostics remain unchanged. The preference is saved with the node and can be set independently of lint enablement. Selecting it again restores icons from the current validated markers without a new syntax or typed worker request. If another tool already uses the glyph margin, its setting and decorations are preserved.

### T27 manual test

1. Install Rev12 and restart Node-RED. Open a Rev11 test node with ESLint enabled and confirm the new checkbox is checked by default. Check spacing in the Setup row.
2. With existing diagnostic markers, uncheck Show ESLint icons. Confirm the ESLint markers and diagnostic count remain, while the ESLint gutter glyphs disappear. Recheck; the glyphs should reappear without waiting for a typed worker.
3. Uncheck and press Done. Reopen, verify the preference persists. Switch nodes and confirm independent settings. Toggle ESLint itself and confirm that Off still controls all lint diagnostics while Show ESLint icons remains a separate preference.
4. Verify cleanup on Close/Done/Cancel and a normal runtime payload. No new lint rules or dependency changes in this revision.

## Revision 13: expanded type-aware rules

Five more rules appear in **Type-aware rules (optional)**, all Off by default alongside the existing Promise rules. Existing configurations and Reset preserve previous behavior; there is no new runtime dependency.

| Rule | Purpose |
| --- | --- |
| `@typescript-eslint/no-misused-promises` | Promise-valued expressions in inappropriate contexts, such as a void-returning callback. |
| `@typescript-eslint/no-unnecessary-condition` | Conditions that the type information shows are unnecessary. Requires effective `strictNullChecks`. |
| `@typescript-eslint/no-unnecessary-type-assertion` | Type assertions that do not change the type. |
| `@typescript-eslint/no-unsafe-member-access` | Property access through `any`. |
| `@typescript-eslint/no-unsafe-assignment` | Unsafe assignments from `any` (including some generic types). |

When `strictNullChecks` is disabled, only the unnecessary-condition rule is skipped; the editor status explains the prerequisite. Its saved severity is not changed. The rule starts working again when Strict Mode or a compatible explicit override enables strictNullChecks. Dynamic data from `msg.payload`, context stores, and missing library declarations may be treated as `any`; prefer assigning to `unknown` and validating/narrowing data, for example with Zod. These checks are advisory and subject to the virtual Program's type accuracy. No fixes are applied automatically.

### T28 manual test

1. Install Rev13, restart Node-RED, open a Rev12 test node, and check all five new rules default Off. Verify existing saved severities, Show ESLint icons, and module types. Reset must restore the original six syntax defaults and all seven typed rules Off.
2. Enable strictNullChecks (via Strict Mode or an explicit compiler override). Set the five new rules to Error, Warning, Information, Hint, Error respectively, in the order shown above. Configure the Zod, Lodash, Signals and path aliases used previously. In On Message enter this diagnostic-only code (do not deploy it with the deliberate findings):

   ```ts
   const schema = zod.object({ quantity: zod.number() });
   const product = schema.parse({ quantity: 15 });
   const quantity = signals.signal(lodash.sum([product.quantity, 5])).value;
   const raw = msg.payload;
   node.warn(raw.quantity);
   function registerHandler(callback: () => void): void { callback(); }
   registerHandler(async () => { await Promise.resolve(1); });
   if (quantity !== undefined) node.warn(quantity);
   const reportQuantity = quantity as number;
   const validated: unknown = msg.payload;
   msg.payload = { total: reportQuantity, path: pathLib.join("/config", "inventory"), status: "SUCCESS" };
   return msg;
   ```

   Expect unsafe assignment on line 4, unsafe member access on 5, misused promise on 7, unnecessary condition on 8, and unnecessary assertion on 9. Validated unknown and typed library expressions should not be flagged by these five rules.
3. Disable strictNullChecks using compiler overrides while keeping the five rules enabled. Verify only the unnecessary-condition finding disappears and Setup identifies the prerequisite. Re-enable strictNullChecks; the finding should return.
4. Toggle all five independently; verify current severity glyphs, suppression when Off, all three executable tabs and cleanup on close/reopen. Confirm an independent TypeScript error is still detected with lint Off.
5. Remove the deliberately unsafe or redundant lines, use `quantity` instead of `reportQuantity`, and run the successful payload with both VM modes. Expected total 20 and path /config/inventory. Keep existing settings or Reset as desired.
