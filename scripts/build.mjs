// Writes public/sw.js with the list of files and a version that changes when any of them changes.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

const pub = new URL('../public/', import.meta.url);
const skip = new Set(['sw.js', '_headers', 'index.html']);
const list = (await readdir(pub, { recursive: true, withFileTypes: true }))
  .filter((d) => d.isFile())
  .map((d) => `${d.parentPath.replace(/\\/g, '/')}/${d.name}`.split('/public/')[1].replace(/^\/+/, ''))
  .filter((f) => !skip.has(f)).sort();
const hash = createHash('sha256');
for (const f of ['index.html', ...list]) hash.update(f).update(await readFile(new URL(f, pub)));
const version = hash.digest('hex').slice(0, 10);
// Licence texts are not needed offline.
const files = ['./', ...list.filter((f) => !/LICENSE|COPYING|OFL|icon-512/.test(f))];
const tpl = await readFile(new URL('sw.template.js', import.meta.url), 'utf8');
await writeFile(new URL('sw.js', pub), tpl.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files, null, 2)));
console.log(`sw.js: version ${version}, ${files.length} files`);
