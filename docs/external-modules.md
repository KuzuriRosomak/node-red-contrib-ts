# Local npm declaration loading (revisions 8–8.1)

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
- Revision 8.1 searches the Node-RED user directory's node_modules first, then absolute directories explicitly configured in the server's NODE_PATH (in order). For example, Home Assistant's add-on may install npm_packages under /opt/node_modules while flows install packages under /config/node_modules. These paths are not hard-coded. Relative NODE_PATH entries, implicit global and ancestor directories, and filesystem roots are excluded. At most 16 configured roots are accepted; missing directories are skipped.
- The restricted resolution host projects these directories into a single logical node_modules tree. Each top-level package is selected from its first existing directory, without mixing files from different installations of that package. DefinitelyTyped packages are selected independently, so a local untyped lodash can use @types/lodash from NODE_PATH. Transitive resolution uses the same logical tree and preserves nested node_modules inside selected packages. This is not a full reproduction of Node's per-importer resolution: packages requiring different top-level versions across roots, PnP, unusual URI characters, and linked packages outside their selected root remain unsupported or may have incomplete types. Both logical and real paths are checked; symlinks escaping the selected physical root and symlink targets with unrelated file types are rejected.
- The TypeScript editor passes only Node-RED's known bundled modules to the native loader (normalizing the node: prefix for that loader). npm packages use the local API instead of speculative types/other/<name>.d.ts requests. This list reflects Node-RED 5.0.9 and may require updates for other releases; custom files supplied through the native other directory are not automatically loaded by this implementation.
- The editor maintains disposable registrations owned by the active node session. It does not replace unrelated existing extra libraries. It cancels old requests, ignores stale callbacks and disposes owned registrations on Done/Cancel. Built-in Node-RED types remain available through the existing editor integration. Monaco still uses shared defaults, not a fully isolated language service for every node.

## Limits and caching

The endpoint accepts at most 16 specifiers per request, 1,500 files, 4 MiB of collected input, 1 MiB per file, and a resolution I/O operation/time budget. These are conservative initial limits, not a hard process-level CPU or memory quota. It performs synchronous resolution on the Node-RED server; large packages may briefly affect the event loop.

The cache stores at most four successful bundles for 30 seconds; existing file size, modification time and real-path identity are checked before a cache hit. The configured root identities and package-directory lookup identities (including missing higher-priority directories) are checked so that a newly installed local package shadows a NODE_PATH package. Missing package results are not cached. New dependencies or changes not represented in the existing stamps may require expiry or restarting the editor/server. The HTTP response is not browser-cacheable.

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

Revision 8 manual integration results (Home Assistant, Node-RED 5.0.9):
- T22.1–T22.3: PASS, Zod inference (six expected errors), 96 files loaded automatically, runtime parse/safeParse, and refresh preserving 96 files / 256,737 characters.
- T22.4–T22.6: PASS, remove/re-add module, Done/Cancel and node isolation (zero models and ExtraLibs after closing), Strict Mode and compiler overrides.
- T22.7: initial FAIL for lodash; diagnostics confirmed lodash in /config/node_modules and /opt/node_modules, while @types/lodash 4.17.28 and @preact/signals-core 1.15.0 exist only in /opt/node_modules. NODE_PATH includes /opt/node_modules and /data/node_modules. Revision 8.1 addresses this layout; manual retest is pending. The initial console also showed native types/other 404s; the editor filter addresses the request path, pending browser verification.

Remaining acceptance tests: rerun lodash and Zod, scoped packages (including @preact/signals-core), built-ins and node: aliases, missing package and later installation, alias changes, rapid switching, expanded editor, module policy, and execution/lifecycle regressions. Confirm no new native npm type 404s.

Full pre-deploy semantic validation, user-import runtime support, shared module declarations, TypeScript upgrades, ESLint and SonarJS are separate future tasks.
