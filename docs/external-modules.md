# Local npm declaration loading (revision 8)

## User guide

Configure a package under Setup → Modules with a valid import-as variable. Save and deploy first if Node-RED has not yet installed the package, then reopen the node. The Monaco editor requests declaration files automatically from the local Node-RED installation. Use **Refresh types** in Setup after installing or updating a package, or when loading failed.

The status reports the number of registered declaration/manifest files and unavailable packages. A package can be installed and work at runtime even if its editor types are unavailable. "Loaded" means that a declaration entry point was resolved; it is not a guarantee of complete semantic validation or that every transitive reference is available. If no declarations are found, install compatible `@types` declarations when available. The loader itself does not install packages.

For example, configure `zod` as `zod`:

```typescript
const schema = zod.object({
    name: zod.string(),
    quantity: zod.number()
});

const product = schema.parse(msg.payload);
msg.payload = product;
return msg;
```

The generated module alias remains the existing editor-only `typeof import(...)` declaration. Runtime loading through RED.import is unchanged (including its default-export handling). An ES module import may work for editor analysis without being a supported runtime import pattern; use the configured alias in executed node code. TypeScript diagnostics do not validate incoming JSON unless the code performs runtime validation.

## Architecture

- A relative HTTP GET request to `node-red-contrib-ts/module-types` uses Node-RED's administrative API. The query parameter `modules` is a JSON array of configured package specifiers. The response provides relative virtual file paths, file contents, module statuses and the server TypeScript version.
- The endpoint requires the `flows.write` permission. With Node-RED authentication disabled, access follows Node-RED's normal administrative access model. It is not an HTTP In endpoint or a public file server. It is disabled when functionExternalModules is false.
- The server validates package names (including scopes and subpaths), handles built-in modules separately, and uses the installed TypeScript compiler's NodeNext resolution in CommonJS and ES module modes. It collects the declaration graph with createProgram, a restricted CompilerHost, no automatic ambient types, and no default TypeScript libraries.
- Declaration files (.d.ts, .d.cts, .d.mts) and the resolution-related parts of package.json are mapped to `file:///node_modules/...` in Monaco. No package runtime code is executed, no registry/CDN is contacted, and the endpoint cannot request arbitrary file paths.
- The loader searches the Node-RED user directory's node_modules only. Both logical and real paths are checked; symlinks to external directories and symlink targets with unrelated file types are rejected. Installations relying on external roots, PnP, unusual URI characters or linked packages outside the root are not supported by this initial implementation.
- The editor maintains disposable registrations owned by the active node session. It does not replace unrelated existing extra libraries. It cancels old requests, ignores stale callbacks and disposes owned registrations on Done/Cancel. Built-in Node-RED types remain available through the existing editor integration. Monaco still uses shared defaults, not a fully isolated language service for every node.

## Limits and caching

The endpoint accepts at most 16 specifiers per request, 1,500 files, 4 MiB of collected input, 1 MiB per file, and a resolution I/O operation/time budget. These are conservative initial limits, not a hard process-level CPU or memory quota. It performs synchronous resolution on the Node-RED server; large packages may briefly affect the event loop.

The cache stores at most four successful bundles for 30 seconds; existing file size, modification time and real-path identity are checked before a cache hit. Missing package results are not cached. New dependencies or changes not represented in the existing stamps may require expiry or restarting the editor/server. The HTTP response is not browser-cacheable.

The endpoint applies conservative requested-package allow/deny restrictions where configured: deny takes precedence; version-qualified allow entries are not interpreted; version-qualified deny entries deny all versions. This is separate from Node-RED's installation policy, not a claim that the full runtime policy or every transitive package's policy is enforced. Only flow writers can request bundles. Do not expose an unauthenticated administrative endpoint to untrusted networks.

## Testing

The pre-implementation manual proof of concept (T21.1–T21.8) on Node-RED 5.0.9, Node.js 24.22.1 and TypeScript 5.9.3 showed:
- the built-in Zod types endpoint returned 404;
- Zod 4.6.7 resolved to 95 .d.cts files (255,132 bytes), with no TypeScript diagnostics in the server probe;
- all 95 declarations plus package.json loaded into Monaco and produced seven expected semantic diagnostics, including inference, required properties, wrong types and the configured alias; no unexpected diagnostic was reported;
- the measured Monaco registration and semantic check was 152 ms, excluding network transfer and server resolution;
- the temporary probe context was deleted.

These are proof-of-concept results, not tests of the shipped loader. The automated endpoint suite can be run after npm run build:

```bash
node --test tests/module-types.test.cjs
```

Manual integration acceptance tests still needed: Zod on open/refresh, add/remove module, missing package and later installation, package with @types, scoped package (including @preact/signals-core), Strict Mode and overrides, multiple nodes and rapid switching, Cancel/Done, expanded editor, module policy, and execution/lifecycle regressions.

Full pre-deploy semantic validation, user-import runtime support, shared module declarations, TypeScript upgrades, ESLint and SonarJS are separate future tasks.
