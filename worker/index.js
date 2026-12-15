// Inkboard on Cloudflare: static files from public/, plus a shared, real-time storage API.
//
// Each "space" (?space=<id>) is one Durable Object. Drawings are stored per element in
// SQLite, so live edits are tiny writes. Clients connect a WebSocket and exchange:
//   hello / presence → cursors, selections and names of everyone in the space
//   ops              → element upserts/deletes, relayed to everyone immediately, then stored
//   change / tree    → someone used the HTTP API (agents); clients refetch
// The HTTP API matches server.js, so the front end works the same on both.
import { DurableObject } from 'cloudflare:workers';

const SPACE_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
const ID_RE = /^[\w.:-]{1,64}$/;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_ELEMENT = 512 * 1024;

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
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function presenceOf(msg) {
  return {
    name: String(msg.name || 'Guest').slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(msg.color) ? msg.color : '#868e96',
    file: typeof msg.file === 'string' ? msg.file.slice(0, 300) : null,
    x: num(msg.x),
    y: num(msg.y),
    sel: Array.isArray(msg.sel) ? msg.sel.slice(0, 20).map(s => String(s).slice(0, 40)) : [],
  };
}

export class Space extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS nodes (path TEXT PRIMARY KEY, type TEXT NOT NULL, mtime REAL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS els (path TEXT NOT NULL, id TEXT NOT NULL, pos REAL NOT NULL, data TEXT NOT NULL, PRIMARY KEY (path, id))');
    this.migrate();
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // v1 stored whole drawings in one row; split them into per-element rows.
  migrate() {
    if (!this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'entries'").toArray().length) return;
    this.ctx.storage.transactionSync(() => {
      for (const r of this.sql.exec('SELECT path, type, mtime, data FROM entries').toArray()) {
        this.sql.exec('INSERT OR IGNORE INTO nodes (path, type, mtime) VALUES (?, ?, ?)', r.path, r.type, r.mtime);
        if (r.type === 'file') {
          let els = [];
          try { els = JSON.parse(r.data || '{}').elements || []; } catch { /* unreadable */ }
          this.replaceEls(r.path, els);
        }
      }
      this.sql.exec('DROP TABLE entries');
    });
  }

  node(path) { return this.sql.exec('SELECT path, type, mtime FROM nodes WHERE path = ?', path).toArray()[0]; }
  subtree(path) {
    return this.sql.exec('SELECT path, type FROM nodes WHERE path = ? OR substr(path, 1, ?) = ?', path, path.length + 1, path + '/').toArray();
  }
  addFolders(paths) {
    for (const p of paths) this.sql.exec("INSERT OR IGNORE INTO nodes (path, type) VALUES (?, 'folder')", p);
  }
  replaceEls(path, els) {
    this.sql.exec('DELETE FROM els WHERE path = ?', path);
    (Array.isArray(els) ? els : []).forEach((e, i) => {
      const id = ID_RE.test(e?.id) ? e.id : `_${i}`;
      this.sql.exec('INSERT OR REPLACE INTO els (path, id, pos, data) VALUES (?, ?, ?, ?)', path, id, i, JSON.stringify(e));
    });
  }
  docText(path) {
    const rows = this.sql.exec('SELECT data FROM els WHERE path = ? ORDER BY pos', path).toArray().map(r => r.data);
    return '{\n  "type": "inkboard",\n  "version": 2,\n  "elements": [' + (rows.length ? '\n    ' + rows.join(',\n    ') + '\n  ' : '') + ']\n}\n';
  }
  bump(node) { return Math.max(Date.now(), (node?.mtime || 0) + 1); }

  broadcast(msg, except) {
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(text); } catch { /* socket already gone */ }
    }
  }
  peers(except) {
    return this.ctx.getWebSockets().filter(w => w !== except).map(w => w.deserializeAttachment()).filter(a => a?.name);
  }

  async fetch(request) {
    try {
      return await this.route(request, new URL(request.url));
    } catch (err) {
      return json({ error: err.message }, err.status || 500);
    }
  }

  async route(request, url) {
    const q = url.searchParams;
    const route = `${request.method} ${url.pathname}`;

    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'expected a websocket upgrade');
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id: crypto.randomUUID().slice(0, 8) });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (route === 'GET /api/tree') {
      const entries = this.sql.exec(
        'SELECT n.path, n.type, n.mtime, (SELECT SUM(length(data)) FROM els e WHERE e.path = n.path) AS size FROM nodes n ORDER BY n.path',
      ).toArray().map(r => (r.type === 'folder' ? { path: r.path, type: 'folder' } : { path: r.path, type: 'file', mtime: r.mtime, size: r.size || 0 }));
      return json({ root: 'shared space', spaces: true, ws: true, live: true, entries });
    }

    if (url.pathname === '/api/file') {
      const path = cleanPath(q.get('path'));
      if (!path.toLowerCase().endsWith('.json')) throw new HttpError(400, 'drawings must end in .json');
      const cur = this.node(path);
      if (request.method === 'GET') {
        if (cur?.type !== 'file') throw new HttpError(404, `not found: ${path}`);
        return new Response(this.docText(path), {
          headers: { 'content-type': 'application/json; charset=utf-8', 'x-mtime': String(cur.mtime), 'cache-control': 'no-store' },
        });
      }
      if (request.method === 'PUT') {
        const body = await request.text();
        if (body.length > MAX_FILE) throw new HttpError(413, 'drawing is too large (max 4 MB)');
        let doc;
        try { doc = JSON.parse(body); } catch { throw new HttpError(400, 'body must be valid JSON'); }
        if (cur?.type === 'folder') throw new HttpError(409, `a folder already exists at ${path}`);
        const base = q.get('base');
        if (base && cur && String(cur.mtime) !== base) return json({ error: 'conflict', mtime: cur.mtime }, 409);
        const mtime = this.bump(cur);
        this.ctx.storage.transactionSync(() => {
          this.addFolders(ancestors(path));
          this.sql.exec("INSERT OR REPLACE INTO nodes (path, type, mtime) VALUES (?, 'file', ?)", path, mtime);
          this.replaceEls(path, doc?.elements);
        });
        this.broadcast({ t: 'change', path, mtime });
        return json({ mtime });
      }
    }

    if (route === 'POST /api/mkdir') {
      const path = cleanPath((await readJSON(request)).path);
      if (this.node(path)?.type === 'file') throw new HttpError(409, `a drawing already exists at ${path}`);
      this.addFolders([...ancestors(path), path]);
      this.broadcast({ t: 'tree' });
      return json({ ok: true });
    }

    if (route === 'POST /api/move') {
      const body = await readJSON(request);
      const from = cleanPath(body.from), to = cleanPath(body.to);
      if (from === to) return json({ ok: true });
      if (to.startsWith(from + '/')) throw new HttpError(400, 'cannot move a folder into itself');
      const rows = this.subtree(from);
      if (!rows.length) throw new HttpError(404, `not found: ${from}`);
      if (from.toLowerCase() !== to.toLowerCase() && this.node(to)) throw new HttpError(409, `already exists: ${to}`);
      this.ctx.storage.transactionSync(() => {
        for (const r of rows) {
          const np = to + r.path.slice(from.length);
          this.sql.exec('UPDATE nodes SET path = ? WHERE path = ?', np, r.path);
          if (r.type === 'file') this.sql.exec('UPDATE els SET path = ? WHERE path = ?', np, r.path);
        }
        this.addFolders(ancestors(to));
      });
      this.broadcast({ t: 'tree' });
      return json({ ok: true });
    }

    if (route === 'DELETE /api/entry') {
      const path = cleanPath(q.get('path'));
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM nodes WHERE path = ? OR substr(path, 1, ?) = ?', path, path.length + 1, path + '/');
        this.sql.exec('DELETE FROM els WHERE path = ? OR substr(path, 1, ?) = ?', path, path.length + 1, path + '/');
      });
      this.broadcast({ t: 'tree' });
      return json({ ok: true });
    }

    throw new HttpError(404, `unknown endpoint: ${route}`);
  }

  // Live edits: relay first (lowest latency), then store.
  applyOps(ws, att, msg) {
    const path = cleanPath(msg.file);
    const node = this.node(path);
    if (node?.type !== 'file') throw new Error(`not found: ${path}`);
    const upserts = (Array.isArray(msg.upserts) ? msg.upserts : []).filter(e => e && ID_RE.test(e.id));
    const deletes = (Array.isArray(msg.deletes) ? msg.deletes : []).filter(id => ID_RE.test(id));
    const order = Array.isArray(msg.order) ? msg.order.filter(id => ID_RE.test(id)) : null;
    const mtime = this.bump(node);
    this.broadcast({ t: 'ops', from: att.id, file: path, upserts, deletes, order, mtime }, ws);
    ws.send(JSON.stringify({ t: 'ack', file: path, mtime }));
    this.ctx.storage.transactionSync(() => {
      let maxPos = this.sql.exec('SELECT COALESCE(MAX(pos), 0) AS m FROM els WHERE path = ?', path).one().m;
      for (const e of upserts) {
        const data = JSON.stringify(e);
        if (data.length > MAX_ELEMENT) continue;
        const updated = this.sql.exec('UPDATE els SET data = ? WHERE path = ? AND id = ?', data, path, e.id).rowsWritten;
        if (!updated) this.sql.exec('INSERT INTO els (path, id, pos, data) VALUES (?, ?, ?, ?)', path, e.id, ++maxPos, data);
      }
      for (const id of deletes) this.sql.exec('DELETE FROM els WHERE path = ? AND id = ?', path, id);
      if (order) order.forEach((id, i) => this.sql.exec('UPDATE els SET pos = ? WHERE path = ? AND id = ?', i, path, id));
      this.sql.exec('UPDATE nodes SET mtime = ? WHERE path = ?', mtime, path);
    });
  }

  webSocketMessage(ws, raw) {
    if (typeof raw !== 'string') return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment() || { id: crypto.randomUUID().slice(0, 8) };
    try {
      if (msg.t === 'hello' || msg.t === 'presence') {
        Object.assign(att, presenceOf(msg));
        try { ws.serializeAttachment(att); } catch { /* attachment too large; keep relaying */ }
        if (msg.t === 'hello') ws.send(JSON.stringify({ t: 'peers', you: att.id, peers: this.peers(ws) }));
        this.broadcast({ t: 'presence', ...att }, ws);
      } else if (msg.t === 'ops') {
        this.applyOps(ws, att, msg);
      }
    } catch (err) {
      try { ws.send(JSON.stringify({ t: 'error', message: err.message })); } catch { /* gone */ }
    }
  }
  webSocketClose(ws, code) {
    this.broadcast({ t: 'leave', id: ws.deserializeAttachment()?.id }, ws);
    try { ws.close(code, 'closing'); } catch { /* already closed */ }
  }
  webSocketError(ws) {
    this.broadcast({ t: 'leave', id: ws.deserializeAttachment()?.id }, ws);
  }
}
