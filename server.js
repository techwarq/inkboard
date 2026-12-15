#!/usr/bin/env node
// Inkboard server — serves the whiteboard and stores every drawing as a plain JSON
// file under ./boards (override with BOARD_DIR). No dependencies.
//
//   node server.js                 → http://127.0.0.1:5178
//   PORT=8080 HOST=0.0.0.0 BOARD_DIR=/data/boards node server.js
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const PORT = Number(process.env.PORT) || 5178;
const HOST = process.env.HOST || '127.0.0.1';
const APP_DIR = __dirname;
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const ROOT = path.resolve(process.env.BOARD_DIR || path.join(APP_DIR, 'boards'));
fs.mkdirSync(ROOT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};
const STATIC = new Set(['/index.html', '/app.js', '/styles.css', '/vendor/rough.js', '/AGENTS.md', '/README.md']);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function boardPath(rel) {
  rel = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel) throw new HttpError(400, 'path is required');
  if (rel.split('/').some(s => s.startsWith('.'))) throw new HttpError(400, `invalid path: ${rel}`);
  const abs = path.resolve(ROOT, rel);
  if (!abs.startsWith(ROOT + path.sep)) throw new HttpError(400, `invalid path: ${rel}`);
  return abs;
}

async function walk(dir, rel = '', out = []) {
  for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const p = rel ? `${rel}/${ent.name}` : ent.name;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push({ path: p, type: 'folder' });
      await walk(abs, p, out);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) {
      const st = await fsp.stat(abs);
      out.push({ path: p, type: 'file', mtime: st.mtimeMs, size: st.size });
    }
  }
  return out;
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJSONBody(req) {
  try { return JSON.parse((await readBody(req)) || '{}'); } catch { throw new HttpError(400, 'body must be JSON'); }
}
function sendJSON(res, status, data) {
  res.writeHead(status, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
const exists = p => fsp.access(p).then(() => true, () => false);

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const q = url.searchParams;

  if (route === 'GET /api/tree') {
    return sendJSON(res, 200, { root: path.basename(ROOT), entries: await walk(ROOT) });
  }
  if (url.pathname === '/api/file') {
    const abs = boardPath(q.get('path'));
    if (!abs.toLowerCase().endsWith('.json')) throw new HttpError(400, 'drawings must end in .json');
    if (req.method === 'GET') {
      let text, st;
      try { [text, st] = await Promise.all([fsp.readFile(abs, 'utf8'), fsp.stat(abs)]); }
      catch { throw new HttpError(404, `not found: ${q.get('path')}`); }
      res.writeHead(200, { 'content-type': MIME['.json'], 'x-mtime': String(st.mtimeMs), 'cache-control': 'no-store' });
      return res.end(text);
    }
    if (req.method === 'PUT') {
      const body = await readBody(req);
      try { JSON.parse(body); } catch { throw new HttpError(400, 'body must be valid JSON'); }
      const base = q.get('base');
      if (base) {
        const st = await fsp.stat(abs).catch(() => null);
        if (st && String(st.mtimeMs) !== base) return sendJSON(res, 409, { error: 'conflict', mtime: st.mtimeMs });
      }
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
      await fsp.writeFile(tmp, body);
      await fsp.rename(tmp, abs);
      return sendJSON(res, 200, { mtime: (await fsp.stat(abs)).mtimeMs });
    }
  }
  if (route === 'POST /api/mkdir') {
    const { path: rel } = await readJSONBody(req);
    await fsp.mkdir(boardPath(rel), { recursive: true });
    return sendJSON(res, 200, { ok: true });
  }
  if (route === 'POST /api/move') {
    const { from, to } = await readJSONBody(req);
    const a = boardPath(from), b = boardPath(to);
    if (a === b) return sendJSON(res, 200, { ok: true });
    if (b.startsWith(a + path.sep)) throw new HttpError(400, 'cannot move a folder into itself');
    if (!(await exists(a))) throw new HttpError(404, `not found: ${from}`);
    if (a.toLowerCase() !== b.toLowerCase() && (await exists(b))) throw new HttpError(409, `already exists: ${to}`);
    await fsp.mkdir(path.dirname(b), { recursive: true });
    await fsp.rename(a, b);
    return sendJSON(res, 200, { ok: true });
  }
  if (route === 'DELETE /api/entry') {
    await fsp.rm(boardPath(q.get('path')), { recursive: true, force: true });
    return sendJSON(res, 200, { ok: true });
  }
  throw new HttpError(404, `unknown endpoint: ${route}`);
}

async function handleStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  if (!STATIC.has(p)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
  const data = await fsp.readFile(path.join(p.endsWith('.md') ? APP_DIR : PUBLIC_DIR, p));
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(data);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await handleStatic(req, res, url);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) sendJSON(res, status, { error: err.message });
    else res.end();
  }
}).listen(PORT, HOST, () => {
  console.log(`Inkboard → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Drawings folder → ${ROOT}`);
});
