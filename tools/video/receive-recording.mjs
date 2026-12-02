/** Receive one browser-recorded WebM on localhost and write it atomically. */
import { createServer } from 'node:http';
import { createWriteStream, mkdirSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  args.set(key.slice(2), process.argv[i + 1] ?? 'true');
  i++;
}

const port = Number(args.get('port') ?? 18105);
const output = resolve(args.get('out') ?? '.art/nuke-ad/raw-nuke.webm');
const pending = `${output}.part`;
mkdirSync(dirname(output), { recursive: true });

const server = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end();
    return;
  }
  if (request.method !== 'POST' || request.url !== '/recording') {
    response.writeHead(404).end('not found');
    return;
  }
  let bytes = 0;
  request.on('data', (chunk) => { bytes += chunk.length; });
  try {
    await pipeline(request, createWriteStream(pending));
    renameSync(pending, output);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ bytes, path: output }));
    console.log(`[capture] wrote ${bytes} bytes to ${output}`);
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[capture] receiver listening on http://127.0.0.1:${port}/recording`);
});
