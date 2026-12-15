// Inkboard on Cloudflare: static files from public/, plus a shared, live-synced
// storage API. Each "space" (?space=<id>) is one Durable Object holding a folder
// tree of drawings in SQLite. Clients get pushed change events over a WebSocket.
//
// The HTTP API matches server.js, so the front end works the same on both.
import { DurableObject } from 'cloudflare:workers';

const SPACE_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
const MAX_FILE = 1.9 * 1024 * 1024; // Durable Object SQLite rows top out at 2 MB

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const space = url.searchParams.get('space') || '';
    if (!SPACE_RE.test(space)) return json({ error: 'missing or invalid ?space= (4–64 chars: a-z, 0-9, -)' }, 400);
    return env.SPACE.get(env.SPACE.idFromName(space)).fetch(request);
  },
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function cleanPath(rel) {
  rel = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel) throw new HttpError(400, 'path is required');
  const parts = rel.split('/');
  if (parts.length > 12 || parts.some(s => !s || s.startsWith('.') || s.length > 120)) throw new HttpError(400, `invalid path: ${rel}`);
  return rel;
}
const ancestors = p => { const parts = p.split('/'); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')); };
async function readJSON(request) {
  try { return await request.json(); } catch { throw new HttpError(400, 'body must be JSON'); }
}

export class Space extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS entries (path TEXT PRIMARY KEY, type TEXT NOT NULL, mtime REAL, data TEXT)');
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    try {
      return await this.route(request, new URL(request.url));
    } catch (err) {
      return json({ error: err.message }, err.status || 500);
    }
  }

  row(path) {
    return this.sql.exec('SELECT path, type, mtime, data FROM entries WHERE path = ?', path).toArray()[0];
  }
  // Rows at `path` or anywhere under it.
  subtree(path) {
    return this.sql.exec('SELECT path, type, mtime FROM entries WHERE path = ? OR substr(path, 1, ?) = ?', path, path.length + 1, path + '/').toArray();
  }
  addFolders(paths) {
    for (const p of paths) this.sql.exec("INSERT OR IGNORE INTO entries (path, type) VALUES (?, 'folder')", p);
  }
  broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(text); } catch { /* socket already gone */ }
    }
  }

  async route(request, url) {
    const q = url.searchParams;
    const route = `${request.method} ${url.pathname}`;

    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'expected a websocket upgrade');
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (route === 'GET /api/tree') {
      const entries = this.sql.exec('SELECT path, type, mtime, length(data) AS size FROM entries ORDER BY path').toArray()
        .map(r => (r.type === 'folder' ? { path: r.path, type: 'folder' } : { path: r.path, type: 'file', mtime: r.mtime, size: r.size }));
      return json({ root: 'shared space', spaces: true, ws: true, entries });
    }

    if (url.pathname === '/api/file') {
      const path = cleanPath(q.get('path'));
      if (!path.toLowerCase().endsWith('.json')) throw new HttpError(400, 'drawings must end in .json');
      const cur = this.row(path);
      if (request.method === 'GET') {
        if (!cur || cur.type !== 'file') throw new HttpError(404, `not found: ${path}`);
        return new Response(cur.data, {
          headers: { 'content-type': 'application/json; charset=utf-8', 'x-mtime': String(cur.mtime), 'cache-control': 'no-store' },
        });
      }
      if (request.method === 'PUT') {
        const body = await request.text();
        if (body.length > MAX_FILE) throw new HttpError(413, 'drawing is too large (max ~1.9 MB)');
        try { JSON.parse(body); } catch { throw new HttpError(400, 'body must be valid JSON'); }
        if (cur?.type === 'folder') throw new HttpError(409, `a folder already exists at ${path}`);
        const base = q.get('base');
        if (base && cur && String(cur.mtime) !== base) return json({ error: 'conflict', mtime: cur.mtime }, 409);
        const mtime = Math.max(Date.now(), (cur?.mtime || 0) + 1);
        this.ctx.storage.transactionSync(() => {
          this.addFolders(ancestors(path));
          this.sql.exec("INSERT OR REPLACE INTO entries (path, type, mtime, data) VALUES (?, 'file', ?, ?)", path, mtime, body);
        });
        this.broadcast({ type: 'change', path, mtime });
        return json({ mtime });
      }
    }

    if (route === 'POST /api/mkdir') {
      const path = cleanPath((await readJSON(request)).path);
      if (this.row(path)?.type === 'file') throw new HttpError(409, `a drawing already exists at ${path}`);
      this.addFolders([...ancestors(path), path]);
      this.broadcast({ type: 'tree' });
      return json({ ok: true });
    }

    if (route === 'POST /api/move') {
      const body = await readJSON(request);
      const from = cleanPath(body.from), to = cleanPath(body.to);
      if (from === to) return json({ ok: true });
      if (to.startsWith(from + '/')) throw new HttpError(400, 'cannot move a folder into itself');
      const rows = this.subtree(from);
      if (!rows.length) throw new HttpError(404, `not found: ${from}`);
      if (from.toLowerCase() !== to.toLowerCase() && this.row(to)) throw new HttpError(409, `already exists: ${to}`);
      this.ctx.storage.transactionSync(() => {
        for (const r of rows) this.sql.exec('UPDATE entries SET path = ? WHERE path = ?', to + r.path.slice(from.length), r.path);
        this.addFolders(ancestors(to));
      });
      this.broadcast({ type: 'tree' });
      return json({ ok: true });
    }

    if (route === 'DELETE /api/entry') {
      const path = cleanPath(q.get('path'));
      this.sql.exec('DELETE FROM entries WHERE path = ? OR substr(path, 1, ?) = ?', path, path.length + 1, path + '/');
      this.broadcast({ type: 'tree' });
      return json({ ok: true });
    }

    throw new HttpError(404, `unknown endpoint: ${route}`);
  }

  webSocketMessage() { /* clients only listen */ }
  webSocketClose(ws, code) {
    try { ws.close(code, 'closing'); } catch { /* already closed */ }
  }
}
