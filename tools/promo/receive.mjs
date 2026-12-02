/**
 * The promo pages' filing cabinet.
 *
 * A browser page cannot write to disk, and a promo shoot produces tens of
 * megabytes of footage that has to outlive the tab: raw takes that the editor
 * reads back, and the finished MP4. This takes a PUT and writes it under one
 * directory, and serves the same files back — nothing else.
 *
 *   node tools/promo/receive.mjs [--port 8199] [--out tools/promo/out]
 *
 * Bound to 127.0.0.1, and every path is checked to stay inside the output
 * directory, so the only thing that can reach it is a page on this machine and
 * the only thing it can touch is its own folder.
 */
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
}
const PORT = Number(args.get('port') ?? 8199);
const ROOT = resolve(args.get('out') ?? 'tools/promo/out');
mkdirSync(ROOT, { recursive: true });

const TYPES = {
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.json': 'application/json',
  '.bin': 'application/octet-stream',
};

/** A path under ROOT, or null for anything that tries to leave it. */
function inside(urlPath) {
  const name = decodeURIComponent(urlPath.replace(/^\/file\//, ''));
  if (!/^[\w.\-/]+$/.test(name) || name.includes('..')) return null;
  const full = resolve(ROOT, name);
  return full.startsWith(ROOT + sep) ? full : null;
}

createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

  const path = req.url?.startsWith('/file/') ? inside(req.url.split('?')[0]) : null;
  if (!path) { res.writeHead(404).end('not found'); return; }

  if (req.method === 'PUT') {
    const parts = [];
    req.on('data', (part) => parts.push(part));
    req.on('end', () => {
      mkdirSync(dirname(path), { recursive: true });
      const body = Buffer.concat(parts);
      writeFileSync(path, body);
      console.log(`[promo] wrote ${path} (${(body.length / 1e6).toFixed(2)} MB)`);
      res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ path, bytes: body.length }));
    });
    return;
  }

  if (req.method === 'GET') {
    try {
      statSync(path);
    } catch {
      res.writeHead(404).end('not found');
      return;
    }
    const type = TYPES[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }).end(readFileSync(path));
    return;
  }

  res.writeHead(405).end();
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[promo] filing to ${ROOT} on http://127.0.0.1:${PORT}`);
});
