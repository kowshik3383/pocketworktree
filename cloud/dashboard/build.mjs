import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const destination = resolve(process.argv[2] || 'dist/server/index.js');
const files = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
];
const assets = Object.fromEntries(await Promise.all(files.map(async ([path, file, type]) =>
  [path, { type, body: await readFile(new URL(file, import.meta.url), 'utf8') }],
)));
const worker = await readFile(new URL('worker.mjs', import.meta.url), 'utf8');
await mkdir(dirname(destination), { recursive: true });
await writeFile(destination, 'const assets = ' + JSON.stringify(assets) + ';\n' + worker);
