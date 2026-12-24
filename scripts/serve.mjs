// Local server with the same headers as production (public/_headers).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pub = new URL('../public/', import.meta.url);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };

export async function serve(port = 0) {
  const headers = (await readFile(new URL('_headers', pub), 'utf8')).split('\n').filter((l) => /^\s+\S+:/.test(l)).map((l) => l.trim().split(/:\s*(.*)/s));
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = new URL(`.${path.endsWith('/') ? `${path}index.html` : path}`, pub);
    if (!file.href.startsWith(pub.href)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      for (const [k, v] of headers) res.setHeader(k, v);
      res.setHeader('content-type', TYPES[extname(file.pathname)] || 'application/octet-stream');
      res.end(body);
    } catch { res.writeHead(404).end('not found'); }
  });
  await new Promise((r) => server.listen(port, r));
  return { url: `http://localhost:${server.address().port}/`, close: () => server.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log((await serve(+process.env.PORT || 8080)).url);
