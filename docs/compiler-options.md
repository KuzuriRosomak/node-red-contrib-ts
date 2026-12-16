# Advanced compiler options

Available in the fork from test revision 7. See [Strict Mode](strict-mode.md) for the basic switch and its limitations.

## Configuration

In the TypeScript node, open **Setup → Compiler options (advanced)**. The main Strict Mode switch remains the default policy; individual rules can override it.

| Selection | Meaning |
| --- | --- |
| Inherit (ON/OFF) | Use the default derived from Strict Mode or the additional rule's default. |
| Enabled | Request that the rule be enabled, subject to its prerequisites. |
| Disabled | Explicitly disable the rule. |

**Reset overrides** clears all individual selections without changing the main Strict Mode switch. Done saves changes; Cancel discards them. Nodes from earlier revisions inherit all options unless overrides are present.

## Strict-family rules

These nine rules inherit the Strict Mode switch.

| Option | What it controls |
| --- | --- |
| noImplicitAny | Reports implicit any when a type cannot be inferred. |
| strictNullChecks | Treats null and undefined as distinct types requiring handling. |
| strictPropertyInitialization | Requires class fields to be definitely initialized. |
| noImplicitThis | Reports this expressions with an implicit any type. |
| strictFunctionTypes | Checks function parameter variance more strictly (with TypeScript's method exceptions). |
| strictBindCallApply | Checks arguments passed through bind, call and apply. |
| useUnknownInCatchVariables | Defaults catch variables to unknown. |
| strictBuiltinIteratorReturn | Uses a stricter return type for built-in iterators. |
| alwaysStrict | Controls JavaScript strict-mode parsing/emission in TypeScript. Here it is an editor option, not a change to runtime emission. |

## Additional rules

These seven options inherit OFF, even when Strict Mode is ON.

| Option | What it controls |
| --- | --- |
| noImplicitReturns | Reports inconsistent return paths. |
| noUncheckedIndexedAccess | Adds undefined to potentially missing indexed values. |
| exactOptionalPropertyTypes | Distinguishes an absent optional field from an explicitly undefined field unless undefined is allowed. |
| noUnusedLocals | Reports unused local declarations. |
| noUnusedParameters | Reports unused function parameters (subject to TypeScript's exemptions). |
| noFallthroughCasesInSwitch | Reports nonempty switch cases that fall through. |
| noImplicitOverride | Requires override modifiers on overriding class members. |

Suggestions about unused declarations can still appear when the corresponding error rule is disabled. Supported behavior also depends on the TypeScript version embedded in Monaco.

## Dependencies

Both strictPropertyInitialization and exactOptionalPropertyTypes require strictNullChecks. When effective strictNullChecks is OFF, their selectors are disabled and their effective values are false. The saved overrides are retained and become effective again when the prerequisite is enabled. The UI displays "Requires strictNullChecks (effective OFF)".

## Examples

With Strict Mode ON, set noUncheckedIndexedAccess and exactOptionalPropertyTypes to Enabled:

```typescript
const names = ["Coffee"];
const name: string = names[0]; // potentially undefined
interface Product { quantity?: number; }
const product: Product = { quantity: undefined }; // not permitted
```

Corrected version:

```typescript
const names = ["Coffee"];
const name: string = names[0] ?? "Unknown";
interface Product { quantity?: number; }
const product: Product = {};
msg.payload = { name, product };
return msg;
```

You can also turn Strict Mode OFF and independently enable noImplicitAny to require parameter types without enabling all other strict rules.

## Storage and implementation

The exported node contains a boolean `strictMode` and a JSON-encoded string `compilerOverrides`, for example:

```json
{
  "strictMode": true,
  "compilerOverrides": "{\"noImplicitAny\":false,\"noUncheckedIndexedAccess\":true}"
}
```

Only the 16 known keys and boolean values are accepted by the editor's normalization function. Inherit is represented by an absent key. Invalid JSON is normalized to empty overrides. The editor resolves the effective options and applies them to shared Monaco compiler defaults; dependency enforcement does not remove stored choices. The runtime transpiler is unchanged.

## Manual regression checks (revision 7)

T20.1–T20.11 passed on the cumulative test package in Node-RED 5.0.9 in Home Assistant:

- UI and default migration from revision 6.
- Diagnostic examples for all seven additional options.
- Disabling selected strict rules while Strict Mode is ON and enabling selected rules while it is OFF.
- Dependency controls, restoration of selections and reset to inheritance.
- Saved configuration, isolation between two nodes, Cancel and restart persistence.
- Async runtime regression: the stock-check example returned two products, one low-stock product and SUCCESS.

Dependency tests confirmed the UI behavior, not an exhaustive compiler-options matrix. These are manual checks, not an automated suite. Full semantic validation at deployment, global configuration and npm declaration resolution remain separate work.
