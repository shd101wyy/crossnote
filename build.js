const { context, build } = require('esbuild');
const { dependencies, devDependencies } = require('./package.json');
const { tailwindPlugin } = require('esbuild-plugin-tailwindcss');
const fs = require('fs');

/**
 * Node.js builtins that esbuild-plugin-polyfill-node provides *empty*
 * polyfills for — if any of these are imported by the ESM library
 * bundle, downstream browser consumers will fail to bundle.
 */
const BROWSER_UNSAFE_IMPORTS = ['crypto'];

function verifyEsmForBrowser(esmPath) {
  const content = fs.readFileSync(esmPath, 'utf8');
  // Match named imports: `import { X } from "mod"`.  Namespace imports
  // (`import * as X from "mod"`) are safe because the empty polyfill
  // exports an empty module, so accessing mod.randomBytes is undefined
  // at runtime (which the D2 renderer already guards against).
  const regex = /import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  let match;
  const found = new Set();
  while ((match = regex.exec(content)) !== null) {
    const mod = match[2];
    const names = match[1].split(',').map((s) => s.trim());
    if (BROWSER_UNSAFE_IMPORTS.includes(mod)) {
      for (const name of names) {
        if (name && !name.startsWith('//')) {
          found.add(`${name} from ${mod}`);
        }
      }
    }
  }
  if (found.size > 0) {
    const list = [...found].join(', ');
    throw new Error(
      `ESM bundle has named imports from browser-unsafe Node.js builtins: ${list}. ` +
        'These will cause esbuild-plugin-polyfill-node failures in browser builds. ' +
        'Replace with browser-compatible alternatives or wrap in an is-browser guard.',
    );
  }
}

/**
 * Leave markdown-it-emoji external except its JSON table, which is inlined
 * so out/esm has no `with { type: 'json' }` (Node 18.15–18.19 reject that)
 * and out/cjs has no runtime require of the table (a bundler of the package
 * with no node_modules, such as the VS Code extension, can still see it).
 */
const inlineMarkdownItEmojiJsonPlugin = {
  name: 'inline-markdown-it-emoji-json',
  setup(build) {
    build.onResolve({ filter: /^markdown-it-emoji(?:\/|$)/ }, (args) => {
      if (args.path.endsWith('.json')) {
        return undefined;
      }
      return { path: args.path, external: true };
    });
  },
};

/**
 * @type {import('esbuild').BuildOptions}
 */
const sharedConfig = {
  entryPoints: ['./src/index.ts'],
  bundle: true,
  minify: true,
  // sourcemap: true,
  external: [
    'fs',
    'module',
    'path',
    'child_process',
    'os',
    'crypto',
    'vm',
    'stream',
    'node:fs/promises',
    'url',
    // === from package.json
    ...Object.keys(dependencies).filter((name) => name !== 'markdown-it-emoji'),
    ...Object.keys(devDependencies),
  ],
  plugins: [inlineMarkdownItEmojiJsonPlugin],
};

/**
 * @type {import('esbuild').BuildOptions}
 */
const cjsConfig = {
  ...sharedConfig,
  platform: 'node', // For CJS
  outfile: './out/cjs/index.cjs',
  target: 'node16',
};

/**
 * @type {import('esbuild').BuildOptions}
 */
const esmConfig = {
  ...sharedConfig,
  // TODO: Support browser
  platform: 'neutral', // For ESM
  outfile: './out/esm/index.mjs',
};

/**
 * @type {import('esbuild').BuildOptions}
 */
const cliConfig = {
  ...sharedConfig,
  entryPoints: ['./src/cli/index.ts'],
  platform: 'node',
  outfile: './out/cli/index.cjs',
  target: 'node18',
  // Keep stack traces and error messages readable for a CLI.
  minify: false,
};

/**
 * @type {import('esbuild').BuildOptions}
 */
const webviewConfig = {
  entryPoints: [
    './src/webview/preview.tsx',
    './src/webview/backlinks.tsx',
    './src/webview/graph-view.tsx',
    './src/webview/mermaid-zoom.ts',
    './src/server-app/server-app.tsx',
  ],
  bundle: true,
  minify: true,
  platform: 'browser',
  // Entries live in src/webview and src/server-app; with an explicit outbase
  // they land at out/webview/preview.js and out/server-app/server-app.js.
  // (The standalone wiki inlines the server-app bundle as its shell.)
  outbase: './src',
  outdir: './out',
  loader: {
    '.png': 'dataurl',
    '.woff': 'dataurl',
    '.woff2': 'dataurl',
    '.eot': 'dataurl',
    '.ttf': 'dataurl',
    '.svg': 'dataurl',
  },
  plugins: [tailwindPlugin({})],
};

async function main() {
  try {
    if (process.argv.includes('--watch')) {
      // CommonJS
      const cjsContext = await context({
        ...cjsConfig,
        sourcemap: true,
      });

      // ESM
      const esmContext = await context({
        ...esmConfig,
        sourcemap: true,
      });

      // CLI
      const cliContext = await context({
        ...cliConfig,
        sourcemap: true,
      });

      // Webview
      const webviewContext = await context({
        ...webviewConfig,
        sourcemap: true,
      });

      await Promise.all([
        cjsContext.watch(),
        esmContext.watch(),
        cliContext.watch(),
        webviewContext.watch(),
      ]);
    } else {
      // CommonJS
      await build(cjsConfig);

      // CLI
      await build(cliConfig);

      // ESM
      await build(esmConfig);

      // Verify the ESM bundle is safe for browser consumers
      verifyEsmForBrowser('./out/esm/index.mjs');

      // Webview
      await build(webviewConfig);
    }
  } catch (error) {
    console.error(error);
  }
}

module.exports = {
  sharedConfig,
  cjsConfig,
  esmConfig,
  cliConfig,
  webviewConfig,
};

if (require.main === module) {
  main();
}
