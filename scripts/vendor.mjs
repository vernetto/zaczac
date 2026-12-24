// Copies the third-party files served by the app from node_modules to public/, with their licences.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const nm = new URL('../node_modules/', import.meta.url);
const pub = new URL('../public/', import.meta.url);
await mkdir(new URL('vendor/', pub), { recursive: true });
await mkdir(new URL('fonts/', pub), { recursive: true });

await copyFile(new URL('mediabunny/dist/bundles/mediabunny.min.mjs', nm), new URL('vendor/mediabunny.min.mjs', pub));
await copyFile(new URL('mediabunny/LICENSE', nm), new URL('vendor/mediabunny.LICENSE.txt', pub));

// The only change: the bare import becomes a relative one, so that no import map is needed.
const aac = await readFile(new URL('@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.min.mjs', nm), 'utf8');
const fixed = aac.replace(/from\s*"mediabunny"/g, 'from"./mediabunny.min.mjs"');
if (fixed === aac) throw new Error('import of mediabunny not found');
await writeFile(new URL('vendor/mediabunny-aac-encoder.min.mjs', pub), fixed);
await copyFile(new URL('@mediabunny/aac-encoder/licenses/ffmpeg/COPYING.LGPLv2.1', nm), new URL('vendor/ffmpeg.COPYING.LGPLv2.1.txt', pub));

const font = new URL('@fontsource-variable/bricolage-grotesque/', nm);
await copyFile(new URL('files/bricolage-grotesque-latin-wght-normal.woff2', font), new URL('fonts/bricolage-grotesque.woff2', pub));
await copyFile(new URL('LICENSE', font), new URL('fonts/OFL.txt', pub));
console.log('vendored');
