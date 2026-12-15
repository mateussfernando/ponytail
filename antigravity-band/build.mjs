import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
fs.mkdirSync(distDir, { recursive: true });

const uiResult = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'ui.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  minify: true,
  write: false,
});

const uiCode = uiResult.outputFiles[0].text;
const template = fs.readFileSync(path.join(__dirname, 'src', 'template.html'), 'utf8');
const html = template.replace('<!--__BAND_SCRIPT__-->', () => `<script>${uiCode}</script>`);
fs.writeFileSync(path.join(distDir, 'band.html'), html, 'utf8');

await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'server.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(distDir, 'server.mjs'),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

console.log('Built dist/band.html and dist/server.mjs');
