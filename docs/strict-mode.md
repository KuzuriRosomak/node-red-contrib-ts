# Strict Mode (editor diagnostics)

Available in the fork from test revision 6.

Open a TypeScript node, select **Setup**, and enable **Strict Mode (editor type checking)**. It is disabled by default, including for nodes imported from older versions that do not have a `strictMode` property.

The setting is saved per node. It affects Monaco's diagnostics for the active TypeScript node, including On Start, On Message, On Stop and its type declarations. It is not a full runtime type checker.

## Examples

With Strict Mode disabled, these expressions may be accepted or receive suggestions. With Strict Mode enabled, they produce type errors:

```typescript
function calculate(price) { // noImplicitAny
    return price * 1.23;
}

function length(name: string | null): number {
    return name.length; // strictNullChecks
}

class Product {
    private quantity: number; // strictPropertyInitialization
    getQuantity(): number { return this.quantity; }
}
```

Correct the types and handle null explicitly:

```typescript
function calculate(price: number): number {
    return price * 1.23;
}

function length(name: string | null): number {
    return name?.length ?? 0;
}

class Product {
    constructor(private quantity: number) {}
    getQuantity(): number { return this.quantity; }
}

msg.payload = calculate(100);
return msg;
```

Strict Mode enables the strict-family compiler options supported by Monaco's TypeScript version. Additional options such as noImplicitReturns are not automatically enabled. Explicit any is still permitted; types are not a substitute for validating incoming data.

## Persistence and isolation

- The boolean `strictMode` is part of the node configuration.
- Changes take effect while editing. Done saves the configuration; Cancel discards pending changes. Deploy persists the saved flow to the runtime.
- Monaco's TypeScript compiler options are shared by models, not intrinsically per-model. The editor applies the active node's settings and restores the previous compiler options when the node dialog closes normally.
- This is not a separate TypeScript language service per node. Concurrent editor sessions and abnormal closure paths have not been comprehensively tested. Restoration concerns compiler options, not all Monaco defaults or extra libraries.
- Runtime transpilation still uses `ts.transpileModule` with its existing permissive options. An editor error is not equivalent to a full semantic build failure.

## Manual verification (revision 6)

T19.1–T19.13 passed on Node-RED 5.0.9 in Home Assistant: UI/default OFF, implicit any, null checks, property initialization, five additional strict-family diagnostics, dynamic toggle, configuration persistence, isolation between two nodes, Cancel, compiler-option restoration observation, restart and asynchronous execution. The restoration observation showed that strict options were absent after closure; it did not compare every option to a captured pre-open snapshot.

No automated test suite or compatibility matrix is implied by these results.
