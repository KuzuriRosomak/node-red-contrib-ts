import { build, context } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const pkg = JSON.parse(await readFile('./package.json', 'utf8'));

const config = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outdir: 'dist',
  external: ['node-red', 'typescript', 'eslint', '@typescript-eslint/parser', '@typescript-eslint/eslint-plugin', '@types/node/package.json'],
  sourcemap: false,
  minify: true,
  treeShaking: true,
  // drop: ['console', 'debugger'],
  legalComments: 'none',
  keepNames: false,
  define: {
    __PKG_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
};

const serverConfig = {
  ...config,
  entryPoints: ["src/typescript.ts", "src/lint-worker.ts"],
};

const clientConfig = {
  ...config,
  entryPoints: ["src/typescript.html.ts"],
};

// Build
async function buildAll() {

  await build(serverConfig);
  await build(clientConfig);

  // Inject JS
  const html = await readFile('src/typescript.html');
  const js = await readFile('dist/typescript.html.js');
  const htmlInjected = String(html).replace('/** INJECT_JS **/', String(js));
  await writeFile('dist/typescript.html', htmlInjected);
  await rm('dist/typescript.html.js');
  
  await cp('src/icons', 'dist/icons', { recursive: true });

}

// Keep the normal package build unchanged. In watch mode, the client JS
// remains in memory and each successful rebuild refreshes the editor HTML.
async function watchAll() {
  await mkdir('dist', { recursive: true });
  const contexts = [];
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.all(contexts.map(ctx => ctx.dispose()));
  };
  try {
    contexts.push(await context(serverConfig));
    contexts.push(await context({
      ...clientConfig,
      write: false,
      plugins: [{
        name: 'node-red-editor-html',
        setup(builder) {
          builder.onLoad({ filter: /typescript\.html\.ts$/ }, async args => ({
            contents: await readFile(args.path, 'utf8'),
            loader: 'ts',
            resolveDir: dirname(args.path),
            watchFiles: [resolve('src/typescript.html'), resolve('src/icons/typescript.svg')],
            watchDirs: [resolve('src/icons')]
          }));
          builder.onEnd(async result => {
            if (result.errors.length) return;
            const html = await readFile('src/typescript.html', 'utf8');
            const js = result.outputFiles[0].text;
            await writeFile('dist/typescript.html', html.replace('/** INJECT_JS **/', js));
            await cp('src/icons', 'dist/icons', { recursive: true });
          });
        }
      }]
    }));
    await Promise.all(contexts.map(ctx => ctx.watch()));
    process.once('SIGINT', () => { void stop(); });
    process.once('SIGTERM', () => { void stop(); });
  } catch (error) {
    await stop();
    throw error;
  }
}

(process.argv.includes('--watch') ? watchAll() : buildAll()).catch((error) => {
  console.error(error);
  process.exit(1);
});
