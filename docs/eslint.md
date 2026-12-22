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
