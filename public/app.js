/* Inkboard — a hand-drawn whiteboard built for AI agents to draw on and humans to review.
 *
 * Agents can drive it three ways (see AGENTS.md):
 *   1. the command bar at the bottom (`rect "Idea"`, `connect a b`, `help`)
 *   2. the JS API on window.board
 *   3. writing JSON files into the boards/ folder (when served by server.js) — the page live-reloads them
 */
(() => {
'use strict';

// ───────────────────────── helpers & constants ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isTyping = t => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
const isNum = s => /^-?\d+(\.\d+)?$/.test(String(s));
const round = n => Math.round(n);

const canvas = $('#canvas');
const ctx = canvas.getContext('2d');
const rc = rough.canvas(canvas);
const gen = rough.generator();
const textEditor = $('#textEditor');
const treeEl = $('#tree');
const searchEl = $('#search');
const titleInput = $('#titleInput');
const cmdInput = $('#cmdInput');
const cmdLog = $('#cmdLog');

// Per-element font. "hand" (rounded, upright handwriting) is the default.
const FONTS = {
  hand: '"Shantell Sans", "Comic Sans MS", cursive',
  sketch: 'Kalam, "Comic Sans MS", "Segoe Print", cursive',
  clean: 'Inter, ui-sans-serif, system-ui, sans-serif',
  code: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
};
const FONT_ALIAS = { handwriting: 'hand', handwritten: 'hand', shantell: 'hand', kalam: 'sketch', sketchy: 'sketch', sans: 'clean', normal: 'clean', inter: 'clean', mono: 'code', monospace: 'code' };
const fam = e => FONTS[e?.fontFamily] || FONTS.hand;
const LINE_H = 1.25;
const ACCENT = '#4f6bed';
const BOX = new Set(['rectangle', 'ellipse', 'diamond', 'note', 'todo']);
const LINEAR = new Set(['line', 'arrow']);
const BINDABLE = new Set([...BOX, 'text']);
const TYPES = new Set([...BOX, ...LINEAR, 'freedraw', 'text']);
const FILL_STYLES = ['hachure', 'cross-hatch', 'solid'];
const STROKE_STYLES = ['solid', 'dashed', 'dotted'];
const PREFIX = { rectangle: 'rect', ellipse: 'ellipse', diamond: 'diamond', note: 'note', todo: 'todo', arrow: 'arrow', line: 'line', freedraw: 'draw', text: 'text' };
const TYPE_ALIAS = { rect: 'rectangle', box: 'rectangle', square: 'rectangle', circle: 'ellipse', oval: 'ellipse', rhombus: 'diamond', decision: 'diamond', sticky: 'note', 'sticky-note': 'note', stickynote: 'note', draw: 'freedraw', pen: 'freedraw', path: 'freedraw', connector: 'arrow', label: 'text', checklist: 'todo', 'todo-list': 'todo', todolist: 'todo', tasks: 'todo' };
const STROKE_NAMED = { black: '#1e1e1e', gray: '#868e96', grey: '#868e96', red: '#e03131', green: '#2f9e44', blue: '#1971c2', orange: '#f08c00', purple: '#9c36b5', pink: '#d6336c', yellow: '#f59f00', teal: '#0c8599', white: '#ffffff' };
const FILL_NAMED = { red: '#ffc9c9', green: '#b2f2bb', blue: '#a5d8ff', yellow: '#ffec99', purple: '#eebefa', pink: '#fcc2d7', orange: '#ffd8a8', gray: '#e9ecef', grey: '#e9ecef', teal: '#99e9f2', white: '#ffffff', black: '#1e1e1e' };
const ROUGH_NAMED = { clean: 0, architect: 0, sketchy: 1, artist: 1, wild: 2, cartoonist: 2 };
const DEFAULT_SIZE = { rectangle: [180, 90], ellipse: [180, 100], diamond: [190, 120], note: [220, 160], todo: [280, 120] };
const TOOL_KEYS = { v: 'select', 1: 'select', h: 'hand', r: 'rectangle', 2: 'rectangle', d: 'diamond', 3: 'diamond', o: 'ellipse', 4: 'ellipse', a: 'arrow', 5: 'arrow', l: 'line', 6: 'line', p: 'freedraw', 7: 'freedraw', t: 'text', 8: 'text', e: 'eraser', 9: 'eraser', n: 'note', 0: 'note', c: 'todo' };
const TYPE_ICON = { rectangle: '▭', ellipse: '◯', diamond: '◇', note: '▤', todo: '☑', arrow: '→', line: '／', freedraw: '✎', text: 'T' };
const HINTS = {
  select: 'Click to select · drag to move · double-click a shape to label it',
  hand: 'Drag to pan the canvas',
  rectangle: 'Drag to draw · hold Shift for a square',
  diamond: 'Drag to draw · hold Shift for equal sides',
  ellipse: 'Drag to draw · hold Shift for a circle',
  note: 'Click to drop a sticky note, or drag to size it',
  todo: 'Click to add a to-do list · tick items by clicking their boxes',
  arrow: 'Drag from one shape to another to connect them',
  line: 'Drag to draw a line · hold Shift to snap the angle',
  freedraw: 'Draw freely',
  text: 'Click anywhere to start typing · Esc to finish',
  eraser: 'Click or drag over shapes to erase them',
};

// ───────────────────────── state ─────────────────────────
const DEFAULT_STYLE = { strokeColor: '#1e1e1e', bgColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, fontSize: 28, fontFamily: 'hand' };
const prefs = loadPrefs();
const state = {
  elements: [],
  selected: new Set(),
  tool: 'select',
  locked: false,
  cam: { x: 0, y: 0, zoom: 1 },
  grid: !!prefs.grid,
  style: { ...DEFAULT_STYLE, ...(prefs.style || {}), ...(prefs.v >= 3 ? {} : { fillStyle: 'solid', bgColor: 'transparent' }) },
};
let action = null;       // current pointer interaction
let editing = null;      // { el, field: 'text' | 'label' } while the text editor is open
let spaceDown = false;
let hoverPoint = null;   // last pointer position in canvas coordinates
let bindHover = null;    // shape an arrow end would attach to
let lastPlaced = null;   // last element added through the agent API (for auto-placement)
let view = { w: 0, h: 0 };

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem('inkboard.prefs')) || {}; } catch { return {}; }
}
function savePrefs() {
  try {
    localStorage.setItem('inkboard.prefs', JSON.stringify({
      v: 3,
      theme: document.body.classList.contains('dark') ? 'dark' : 'light',
      grid: state.grid,
      sidebar: !document.body.classList.contains('sidebar-closed'),
      outline: !$('#outline').classList.contains('hidden'),
      style: state.style,
    }));
  } catch { /* storage blocked */ }
}

const selectedEls = () => state.elements.filter(e => state.selected.has(e.id));
const findEl = id => state.elements.find(e => e.id === id);

// ───────────────────────── geometry ─────────────────────────
function bounds(e) {
  if (e.points) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [px, py] of e.points) {
      if (px < x1) x1 = px; if (px > x2) x2 = px;
      if (py < y1) y1 = py; if (py > y2) y2 = py;
    }
    return { x: e.x + x1, y: e.y + y1, w: x2 - x1, h: y2 - y1 };
  }
  return { x: Math.min(e.x, e.x + e.w), y: Math.min(e.y, e.y + e.h), w: Math.abs(e.w), h: Math.abs(e.h) };
}
function unionBounds(els) {
  if (!els.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const e of els) {
    const b = bounds(e);
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
const centerOf = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function nearPolyline(p, pts, tol) {
  if (pts.length === 1) return Math.hypot(p.x - pts[0][0], p.y - pts[0][1]) <= tol;
  for (let i = 0; i < pts.length - 1; i++) {
    if (distToSeg(p.x, p.y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= tol) return true;
  }
  return false;
}
function pointInPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inRect = (p, b, pad = 0) => p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
const rectFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

function hitElement(e, p) {
  const tol = 8 / state.cam.zoom + e.strokeWidth / 2;
  if (LINEAR.has(e.type) && e.label) {
    const L = getCache(e).label;
    if (L && inRect(p, { x: e.x + L.x - L.w / 2, y: e.y + L.y, w: L.w, h: L.lines.length * L.lh }, 4)) return true;
  }
  const b = bounds(e);
  if (!inRect(p, b, tol)) return false;
  const filled = e.bgColor !== 'transparent' || !!e.label;
  switch (e.type) {
    case 'text': case 'note': case 'todo': return true;
    case 'rectangle': {
      if (filled) return true;
      return nearPolyline(p, [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h], [b.x, b.y]], tol);
    }
    case 'diamond': {
      const c = [[b.x + b.w / 2, b.y], [b.x + b.w, b.y + b.h / 2], [b.x + b.w / 2, b.y + b.h], [b.x, b.y + b.h / 2]];
      if (filled && pointInPoly(p, c)) return true;
      return nearPolyline(p, [...c, c[0]], tol);
    }
    case 'ellipse': {
      const rx = b.w / 2, ry = b.h / 2;
      if (rx < 2 || ry < 2) return true;
      const d = Math.hypot((p.x - b.x - rx) / rx, (p.y - b.y - ry) / ry);
      if (filled && d <= 1) return true;
      return Math.abs(d - 1) * Math.min(rx, ry) <= tol;
    }
    default:
      return nearPolyline(p, e.points.map(([x, y]) => [e.x + x, e.y + y]), tol);
  }
}
function hitTest(p) {
  for (let i = state.elements.length - 1; i >= 0; i--) {
    if (hitElement(state.elements[i], p)) return state.elements[i];
  }
  return null;
}
function shapeAt(p, excludeId) {
  for (let i = state.elements.length - 1; i >= 0; i--) {
    const e = state.elements[i];
    if (BINDABLE.has(e.type) && e.id !== excludeId && inRect(p, bounds(e), 4)) return e;
  }
  return null;
}
function snapAngle(dx, dy) {
  const step = Math.PI / 12;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  const l = Math.hypot(dx, dy);
  return [Math.cos(a) * l, Math.sin(a) * l];
}

// ───────────────────────── elements ─────────────────────────
function nextId(type, taken = new Set(state.elements.map(e => e.id))) {
  const p = PREFIX[type] || type;
  const re = new RegExp(`^${p}-(\\d+)$`);
  let n = 1;
  for (const id of taken) { const m = re.exec(id); if (m) n = Math.max(n, +m[1] + 1); }
  while (taken.has(`${p}-${n}`)) n++;
  return `${p}-${n}`;
}
const validId = id => typeof id === 'string' && /^[\w.:-]{1,64}$/.test(id);

function createElement(type, x = 0, y = 0, taken, forcedId) {
  const s = state.style;
  const id = forcedId || nextId(type, taken);
  taken?.add(id);
  const e = {
    id, type, x, y, seed: newSeed(), version: 1,
    strokeColor: s.strokeColor, bgColor: s.bgColor, fillStyle: s.fillStyle,
    strokeWidth: s.strokeWidth, strokeStyle: s.strokeStyle, roughness: s.roughness, opacity: s.opacity,
    fontFamily: s.fontFamily || 'hand',
  };
  if (BOX.has(type)) { e.w = 0; e.h = 0; e.label = ''; e.fontSize = 20; }
  if (type === 'note') Object.assign(e, { bgColor: '#ffec99', fillStyle: 'solid', strokeColor: '#1e1e1e', strokeWidth: 1, strokeStyle: 'solid', fontSize: 18 });
  if (type === 'todo') { delete e.label; Object.assign(e, { title: 'To-do', items: [], fontSize: 18 }); }
  if (LINEAR.has(type)) { e.points = [[0, 0], [0, 0]]; e.start = null; e.end = null; e.label = ''; e.fontSize = 18; }
  if (type === 'freedraw') e.points = [[0, 0]];
  if (type === 'text') { e.text = ''; e.fontSize = s.fontSize; e.w = 0; e.h = s.fontSize * LINE_H; }
  return e;
}
function normalize(e) {
  if (!BOX.has(e.type)) return;
  if (e.w < 0) { e.x += e.w; e.w = -e.w; }
  if (e.h < 0) { e.y += e.h; e.h = -e.h; }
  e.version++;
}
function measureText(e) {
  ctx.save();
  ctx.font = `${e.fontSize}px ${fam(e)}`;
  const lines = e.text.split('\n');
  e.w = Math.max(1, ...lines.map(l => ctx.measureText(l).width));
  e.h = lines.length * e.fontSize * LINE_H;
  ctx.restore();
}
function removeElements(ids) {
  state.elements = state.elements.filter(e => !ids.has(e.id));
  for (const id of ids) state.selected.delete(id);
}
function toColor(v, kind) {
  v = String(v ?? '').trim();
  if (!v || v === 'none' || v === 'transparent') return 'transparent';
  return (kind === 'fill' ? FILL_NAMED : STROKE_NAMED)[v.toLowerCase()] || v;
}
const normType = t => { t = String(t || '').toLowerCase(); return TYPE_ALIAS[t] || t; };

// Applies a loose, agent-friendly property bag to an element.
// Accepts aliases (width/height, fill/stroke, from/to, size, …) and named colors.
function applyProps(e, r, isNew = false) {
  const pick = (...ks) => { for (const k of ks) if (r[k] !== undefined) return r[k]; };
  const num = v => (v === undefined || v === null || v === '' || !isFinite(+v)) ? undefined : +v;
  let v;
  if ((v = pick('strokeColor', 'stroke', 'color')) !== undefined) e.strokeColor = toColor(v, 'stroke');
  if ((v = pick('bgColor', 'backgroundColor', 'fill', 'background')) !== undefined && e.type !== 'text') e.bgColor = toColor(v, 'fill');
  if ((v = pick('fillStyle')) !== undefined && FILL_STYLES.includes(v)) e.fillStyle = v;
  if ((v = num(pick('strokeWidth', 'thickness'))) !== undefined) e.strokeWidth = clamp(v, 0.5, 20);
  if ((v = pick('strokeStyle')) !== undefined && STROKE_STYLES.includes(v)) e.strokeStyle = v;
  if (r.dashed === true || r.dashed === 'true') e.strokeStyle = 'dashed';
  if (r.dotted === true || r.dotted === 'true') e.strokeStyle = 'dotted';
  if ((v = pick('roughness', 'rough', 'sloppiness')) !== undefined) {
    const n = ROUGH_NAMED[String(v).toLowerCase()] ?? num(v);
    if (n !== undefined) e.roughness = clamp(Math.round(n), 0, 2);
  }
  if ((v = num(pick('opacity'))) !== undefined) e.opacity = clamp(v, 5, 100);
  if ((v = num(pick('fontSize', 'size'))) !== undefined && e.type !== 'freedraw') e.fontSize = clamp(v, 6, 200);
  if ((v = pick('fontFamily', 'font')) !== undefined) {
    const f = String(v).toLowerCase();
    if (FONTS[FONT_ALIAS[f] || f]) e.fontFamily = FONT_ALIAS[f] || f;
  }
  if (Number.isFinite(+r.seed) && +r.seed > 0) e.seed = +r.seed;
  if (typeof r.by === 'string') e.by = r.by;

  if (e.type === 'text') { if ((v = pick('text', 'label', 'content')) !== undefined) e.text = String(v ?? ''); }
  else if (e.type === 'todo') {
    if ((v = pick('title', 'label', 'name')) !== undefined) e.title = String(v ?? '');
    if (Array.isArray(v = pick('items', 'tasks'))) e.items = v.map(todoItem).filter(Boolean);
    else if ((v = pick('text')) !== undefined) Object.assign(e, parseTodo(String(v ?? ''), e.title));
  }
  else if (BOX.has(e.type) || LINEAR.has(e.type)) { if ((v = pick('label', 'text')) !== undefined) e.label = String(v ?? ''); }

  if (BOX.has(e.type)) {
    if ((v = num(pick('w', 'width'))) !== undefined) e.w = v;
    if ((v = num(pick('h', 'height'))) !== undefined) e.h = v;
  }
  if (e.type === 'text') measureText(e);
  if (e.type === 'todo') fitTodo(e);

  const x = num(pick('x')), y = num(pick('y'));
  if (x !== undefined) e.x = x;
  if (y !== undefined) e.y = y;

  if (e.points) {
    if (Array.isArray(r.points)) {
      const pts = r.points
        .map(p => Array.isArray(p) ? [+p[0] || 0, +p[1] || 0] : p && typeof p === 'object' ? [+p.x || 0, +p.y || 0] : null)
        .filter(Boolean);
      if (pts.length) e.points = pts;
      if (LINEAR.has(e.type) && e.points.length < 2) e.points.push([...e.points[0]]);
    } else if (num(r.x2) !== undefined || num(r.y2) !== undefined) {
      e.points = [[0, 0], [(num(r.x2) ?? e.x) - e.x, (num(r.y2) ?? e.y) - e.y]];
    }
  }
  if (LINEAR.has(e.type)) {
    if ((v = pick('start', 'from')) !== undefined) e.start = v ? String(v) : null;
    if ((v = pick('end', 'to')) !== undefined) e.end = v ? String(v) : null;
  }

  const rel = relativeSpec(r);
  if (rel) placeRelative(e, rel);
  else if (isNew && x === undefined && y === undefined && !(LINEAR.has(e.type) && (e.start || e.end))) autoPlace(e);
  e.version++;
}
function relativeSpec(r) {
  const dirs = { rightof: 'right', right: 'right', leftof: 'left', left: 'left', below: 'below', under: 'below', beneath: 'below', above: 'above', over: 'above' };
  for (const [k, v] of Object.entries(r)) {
    const d = dirs[k.toLowerCase().replace(/[-_]/g, '')];
    if (d && typeof v === 'string') return { dir: d, ref: v, gap: isFinite(+r.gap) ? +r.gap : 90 };
  }
  return null;
}
function placeRelative(e, { dir, ref, gap }) {
  const target = findEl(ref);
  if (!target) throw new Error(`No element with id “${ref}”`);
  const b = bounds(target), eb = bounds(e);
  let nx, ny;
  if (dir === 'right') { nx = b.x + b.w + gap; ny = b.y + b.h / 2 - eb.h / 2; }
  else if (dir === 'left') { nx = b.x - gap - eb.w; ny = b.y + b.h / 2 - eb.h / 2; }
  else if (dir === 'below') { nx = b.x + b.w / 2 - eb.w / 2; ny = b.y + b.h + gap; }
  else { nx = b.x + b.w / 2 - eb.w / 2; ny = b.y - gap - eb.h; }
  e.x += nx - eb.x;
  e.y += ny - eb.y;
}
function autoPlace(e) {
  if (lastPlaced && state.elements.includes(lastPlaced) && !LINEAR.has(lastPlaced.type) && lastPlaced !== e) {
    placeRelative(e, { dir: 'right', ref: lastPlaced.id, gap: 110 });
    return;
  }
  // Otherwise: below everything already on the board, so nothing gets covered.
  const others = unionBounds(state.elements.filter(o => o !== e));
  const eb = bounds(e);
  if (others) {
    e.x += round(others.x) - eb.x;
    e.y += round(others.y + others.h + 80) - eb.y;
    return;
  }
  const c = toWorld({ x: view.w / 2, y: view.h / 2 });
  e.x += round(c.x - eb.w / 2) - eb.x;
  e.y += round(c.y - eb.h / 2) - eb.y;
}

// Builds an element from a loose spec. keepIds: honour spec.id when it is free.
function fromSpec(r, taken, keepIds = true, by) {
  if (!r || typeof r !== 'object' || r.isDeleted) return null;
  const type = normType(r.type);
  if (!TYPES.has(type)) return null;
  const forced = keepIds && validId(r.id) && !taken.has(r.id) ? r.id : null;
  const e = createElement(type, 0, 0, taken, forced);
  if (BOX.has(type)) [e.w, e.h] = DEFAULT_SIZE[type];
  if (type !== 'note') e.fillStyle = 'solid';
  if (LINEAR.has(type)) e.points = [[0, 0], [120, 0]];
  applyProps(e, r, true);
  if (by) e.by = by;
  if (type === 'text' && !e.text.trim()) return null;
  if (e.points && !e.points.length) return null;
  return e;
}
// Normalizes a list of stored/imported elements (also reads the common hand-drawn-whiteboard JSON shape).
function sanitize(list, { keepIds = true } = {}) {
  const taken = new Set();
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    try {
      const e = fromSpec({ ...r, x: r?.x ?? 0, y: r?.y ?? 0 }, taken, keepIds);
      if (e) { e._src = r.id; out.push(e); }
    } catch { /* skip broken element */ }
  }
  if (!keepIds) {
    const map = new Map(out.map(e => [e._src, e.id]));
    for (const e of out) if (LINEAR.has(e.type)) { e.start = map.get(e.start) || null; e.end = map.get(e.end) || null; }
  }
  for (const e of out) delete e._src;
  return out;
}

// ───────────────────────── to-do lists ─────────────────────────
const todoItem = it => (typeof it === 'string' ? { text: it, done: false }
  : it && typeof it === 'object' ? { text: String(it.text ?? it.title ?? ''), done: !!(it.done ?? it.checked) } : null);
// "Title\n[ ] task\n[x] done task" ⇄ { title, items }. Plain lines become unchecked tasks.
function parseTodo(text, fallbackTitle = 'To-do') {
  let title = null;
  const items = [];
  for (const raw of String(text).split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const m = /^(?:[-*•]\s*)?\[( |x|X|✓)?\]\s*(.*)$/.exec(l);
    if (m) { items.push({ text: m[2], done: !!m[1] && m[1] !== ' ' }); continue; }
    if (title === null && !items.length) { title = l.replace(/^#+\s*/, ''); continue; }
    items.push({ text: l.replace(/^[-*•]\s+/, ''), done: false });
  }
  return { title: title ?? fallbackTitle, items };
}
const todoText = e => [e.title, ...e.items.map(i => `${i.done ? '[x]' : '[ ]'} ${i.text}`)].join('\n');
function todoLayout(e) {
  const fs = e.fontSize || 18, lh = fs * LINE_H, w = Math.max(Math.abs(e.w), 160);
  const tfs = Math.round(fs * 1.3), tlh = tfs * LINE_H;
  const titleLines = wrapLines(e.title || 'To-do', `${tfs}px ${fam(e)}`, w - 32);
  let y = 14 + titleLines.length * tlh + 12;
  const divider = y - 6;
  const rows = e.items.map(it => {
    const lines = wrapLines(it.text || ' ', `${fs}px ${fam(e)}`, w - 60);
    const r = { y, lines, done: it.done };
    y += lines.length * lh + 6;
    return r;
  });
  if (!rows.length) y += lh + 6;
  return { fs, lh, tfs, tlh, w, titleLines, divider, rows, h: y + 10 };
}
function fitTodo(e) {
  if (e.type !== 'todo') return;
  e.w = Math.max(Math.abs(e.w) || DEFAULT_SIZE.todo[0], 160);
  e.h = todoLayout(e).h;
}
// Index of the checkbox under p, or -1.
function todoCheckAt(e, p) {
  if (e?.type !== 'todo') return -1;
  const L = getCache(e).todo, lx = p.x - e.x, ly = p.y - e.y;
  if (lx < 6 || lx > 42) return -1;
  return L.rows.findIndex(r => ly >= r.y - 3 && ly <= r.y + L.lh + 3);
}
function toggleTodo(e, i, done) {
  const it = e.items[i];
  if (!it) throw new Error(`${e.id} has no item ${i + 1}`);
  it.done = done ?? !it.done;
  e.version++;
}

// ───────────────────────── labels & bindings ─────────────────────────
function wrapLines(text, font, maxW) {
  ctx.save();
  ctx.font = font;
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(' ')) {
      const test = line ? line + ' ' + w : w;
      if (line && ctx.measureText(test).width > maxW) { out.push(line); line = w; }
      else line = test;
    }
    out.push(line);
  }
  ctx.restore();
  return out;
}
// Midpoint along a polyline: [x, y, dx, dy of that segment, total length].
function polyMid(pts) {
  const segs = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    segs.push(l); total += l;
  }
  let half = total / 2;
  for (let i = 0; i < segs.length; i++) {
    if (half <= segs[i] || i === segs.length - 1) {
      const t = segs[i] ? Math.min(1, half / segs[i]) : 0;
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
      return [pts[i][0] + dx * t, pts[i][1] + dy * t, dx, dy, total];
    }
    half -= segs[i];
  }
  return [pts[0][0], pts[0][1], 1, 0, 0];
}
// Label position relative to the element origin.
function labelLayout(e, text = e.label) {
  if (!text) return null;
  const fs = e.fontSize || 20, font = `${fs}px ${fam(e)}`, lh = fs * LINE_H;
  if (BOX.has(e.type)) {
    const w = Math.abs(e.w), h = Math.abs(e.h), ox = Math.min(0, e.w), oy = Math.min(0, e.h);
    if (e.type === 'note') {
      const maxW = Math.max(w - 28, fs);
      return { font, fs, lh, align: 'left', lines: wrapLines(text, font, maxW), x: ox + 14, y: oy + 14, w: maxW };
    }
    const maxW = Math.max(e.type === 'rectangle' ? w - 20 : w * (e.type === 'ellipse' ? 0.72 : 0.55), fs);
    const lines = wrapLines(text, font, maxW);
    return { font, fs, lh, align: 'center', lines, x: ox + w / 2, y: oy + h / 2 - (lines.length * lh) / 2, w: maxW };
  }
  const lines = String(text).split('\n');
  const [mx, my, dx, dy, total] = polyMid(e.points);
  ctx.save();
  ctx.font = font;
  const bw = Math.max(...lines.map(l => ctx.measureText(l).width));
  ctx.restore();
  const th = lines.length * lh;
  const base = { font, fs, lh, align: 'center', lines, w: bw, bg: true };
  // Sit on the arrow when it is long enough; otherwise beside it so the arrow stays visible.
  if (bw + 40 <= total * 0.5) return { ...base, x: mx, y: my - th / 2 };
  if (Math.abs(dx) >= Math.abs(dy)) return { ...base, x: mx, y: my - th - 8 };
  return { ...base, x: mx + bw / 2 + 12, y: my - th / 2 };
}
// Point on the outline of `el` in the direction of `toward`, pushed out by `gap`.
function edgePoint(el, toward, gap = 7) {
  const b = bounds(el), c = centerOf(b);
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const rx = Math.max(b.w / 2, 1), ry = Math.max(b.h / 2, 1);
  let t;
  if (el.type === 'ellipse') t = 1 / Math.hypot(dx / rx, dy / ry);
  else if (el.type === 'diamond') t = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
  else t = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  const len = Math.hypot(dx, dy);
  return { x: c.x + dx * t + (dx / len) * gap, y: c.y + dy * t + (dy / len) * gap };
}
// Keeps arrows/lines attached to the shapes they connect.
function syncBindings() {
  let map = null;
  for (const e of state.elements) {
    if (!LINEAR.has(e.type) || (!e.start && !e.end)) continue;
    map ||= new Map(state.elements.map(x => [x.id, x]));
    const s = e.start && map.get(e.start), t = e.end && map.get(e.end);
    if (!s && !t) continue;
    const n = e.points.length - 1;
    const wp = i => ({ x: e.x + e.points[i][0], y: e.y + e.points[i][1] });
    let p0 = wp(0), pn = wp(n);
    if (s) p0 = edgePoint(s, t && n === 1 ? centerOf(bounds(t)) : wp(1));
    if (t) pn = edgePoint(t, s && n === 1 ? centerOf(bounds(s)) : wp(n - 1));
    const a = [p0.x - e.x, p0.y - e.y], b = [pn.x - e.x, pn.y - e.y];
    const [o0, on] = [e.points[0], e.points[n]];
    if (Math.abs(a[0] - o0[0]) + Math.abs(a[1] - o0[1]) + Math.abs(b[0] - on[0]) + Math.abs(b[1] - on[1]) > 0.01) {
      e.points[0] = a;
      e.points[n] = b;
      e.version++;
    }
  }
}
function detachArrows(sel) {
  const ids = new Set(sel.map(e => e.id));
  for (const e of sel) {
    if (!LINEAR.has(e.type)) continue;
    if (e.start && !ids.has(e.start)) e.start = null;
    if (e.end && !ids.has(e.end)) e.end = null;
  }
}

// ───────────────────────── rendering ─────────────────────────
const cache = new Map();

function roughOpts(e) {
  const o = { seed: e.seed, stroke: e.strokeColor, strokeWidth: e.strokeWidth, roughness: e.roughness, preserveVertices: true };
  if (e.roughness === 0) o.disableMultiStroke = true;
  if (e.strokeStyle === 'dashed') { o.strokeLineDash = [8 + e.strokeWidth * 2, 6 + e.strokeWidth * 2]; o.disableMultiStroke = true; }
  if (e.strokeStyle === 'dotted') { o.strokeLineDash = [1, 4 + e.strokeWidth * 2]; o.disableMultiStroke = true; }
  if (e.bgColor !== 'transparent' && BOX.has(e.type)) {
    o.fill = e.bgColor;
    o.fillStyle = e.fillStyle;
    o.hachureGap = 4 + e.strokeWidth * 2;
    o.fillWeight = e.strokeWidth / 2;
  }
  return o;
}
function buildDrawables(e) {
  const o = roughOpts(e);
  switch (e.type) {
    case 'rectangle': case 'note': return [gen.rectangle(0, 0, e.w, e.h, o)];
    case 'todo': {
      const L = todoLayout(e), thin = { ...o, fill: undefined, strokeWidth: Math.max(1, e.strokeWidth * 0.6) };
      const d = [gen.rectangle(0, 0, e.w, L.h, o), gen.line(14, L.divider, e.w - 14, L.divider, thin)];
      for (const r of L.rows) {
        const cy = r.y + (L.lh - 16) / 2;
        d.push(gen.rectangle(16, cy, 16, 16, { ...thin, strokeWidth: 1.5 }));
        if (r.done) d.push(gen.linearPath([[19, cy + 8], [23, cy + 13], [31, cy + 2]], { ...thin, strokeWidth: 2.2, roughness: Math.min(e.roughness, 1) }));
      }
      return d;
    }
    case 'ellipse': return [gen.ellipse(e.w / 2, e.h / 2, Math.abs(e.w), Math.abs(e.h), o)];
    case 'diamond': return [gen.polygon([[e.w / 2, 0], [e.w, e.h / 2], [e.w / 2, e.h], [0, e.h / 2]], o)];
    case 'line': return [gen.linearPath(e.points, o)];
    case 'arrow': {
      const pts = e.points, d = [gen.linearPath(pts, o)];
      const [x2, y2] = pts[pts.length - 1], [x1, y1] = pts[pts.length - 2];
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len > 1) {
        const a = Math.atan2(y2 - y1, x2 - x1);
        const s = Math.min(14 + e.strokeWidth * 3, len * 0.5);
        d.push(gen.linearPath([
          [x2 - s * Math.cos(a - 0.45), y2 - s * Math.sin(a - 0.45)],
          [x2, y2],
          [x2 - s * Math.cos(a + 0.45), y2 - s * Math.sin(a + 0.45)],
        ], { ...o, strokeLineDash: undefined }));
      }
      return d;
    }
  }
  return [];
}
function freedrawPathD(pts) {
  const r = n => Math.round(n * 100) / 100;
  if (pts.length < 2) { const [x, y] = pts[0] || [0, 0]; return `M${r(x)} ${r(y)} L${r(x + 0.1)} ${r(y + 0.1)}`; }
  let d = `M${r(pts[0][0])} ${r(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i], [nx, ny] = pts[i + 1];
    d += ` Q${r(x)} ${r(y)} ${r((x + nx) / 2)} ${r((y + ny) / 2)}`;
  }
  const l = pts[pts.length - 1];
  return d + ` L${r(l[0])} ${r(l[1])}`;
}
function getCache(e) {
  let c = cache.get(e.id);
  if (c && c.v === e.version && c.e === e) return c;
  c = { v: e.version, e };
  if (e.type === 'freedraw') { c.dStr = freedrawPathD(e.points); c.path = new Path2D(c.dStr); }
  else if (e.type === 'todo') { c.todo = todoLayout(e); e.h = c.todo.h; c.d = buildDrawables(e); }
  else if (e.type !== 'text') { c.d = buildDrawables(e); c.label = labelLayout(e); }
  cache.set(e.id, c);
  return c;
}
function drawLabel(c, e) {
  const L = getCache(e).label;
  if (!L) return;
  c.font = L.font;
  c.textBaseline = 'top';
  c.textAlign = L.align;
  if (L.bg) {
    c.fillStyle = '#ffffff';
    c.fillRect(L.x - L.w / 2 - 5, L.y - 2, L.w + 10, L.lines.length * L.lh + 4);
  }
  c.fillStyle = e.strokeColor;
  L.lines.forEach((l, i) => c.fillText(l, L.x, L.y + i * L.lh + L.fs * 0.1));
}
function drawTodoText(c, e) {
  const L = getCache(e).todo;
  c.textBaseline = 'top';
  c.textAlign = 'left';
  c.fillStyle = e.strokeColor;
  c.font = `${L.tfs}px ${fam(e)}`;
  L.titleLines.forEach((l, i) => c.fillText(l, 16, 14 + i * L.tlh + L.tfs * 0.1));
  c.font = `${L.fs}px ${fam(e)}`;
  if (!L.rows.length) {
    c.save(); c.globalAlpha *= 0.45;
    c.fillText('Double-click to add tasks', 16, L.divider + 10);
    c.restore();
  }
  for (const r of L.rows) {
    c.save();
    if (r.done) c.globalAlpha *= 0.5;
    r.lines.forEach((l, i) => {
      c.fillText(l, 44, r.y + i * L.lh + L.fs * 0.1);
      if (r.done) c.fillRect(44, r.y + i * L.lh + L.lh * 0.55, c.measureText(l).width, Math.max(1.2, L.fs / 14));
    });
    c.restore();
  }
}
function drawElement(c, r, e) {
  const isEditing = editing && editing.el === e;
  if (isEditing && editing.field === 'text') return;
  c.save();
  c.globalAlpha = e.opacity / 100;
  c.translate(e.x, e.y);
  if (e.type === 'text') {
    c.font = `${e.fontSize}px ${fam(e)}`;
    c.fillStyle = e.strokeColor;
    c.textBaseline = 'top';
    e.text.split('\n').forEach((l, i) => c.fillText(l, 0, i * e.fontSize * LINE_H + e.fontSize * 0.1));
  } else if (e.type === 'freedraw') {
    c.strokeStyle = e.strokeColor;
    c.lineWidth = e.strokeWidth * 1.4;
    c.lineCap = c.lineJoin = 'round';
    c.stroke(getCache(e).path);
  } else {
    if (e.type === 'note') {
      c.fillStyle = 'rgba(0,0,0,.09)';
      c.fillRect(Math.min(0, e.w) + 4, Math.min(0, e.h) + 6, Math.abs(e.w), Math.abs(e.h));
    }
    if (e.strokeStyle === 'dotted') c.lineCap = 'round';
    for (const d of getCache(e).d) r.draw(d);
    if (!isEditing) e.type === 'todo' ? drawTodoText(c, e) : drawLabel(c, e);
  }
  c.restore();
}

function handlePositions(b) {
  const z = state.cam.zoom, p = 6 / z;
  const x1 = b.x - p, y1 = b.y - p, x2 = b.x + b.w + p, y2 = b.y + b.h + p, mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const hs = { nw: [x1, y1], ne: [x2, y1], se: [x2, y2], sw: [x1, y2] };
  if (b.w * z > 40) { hs.n = [mx, y1]; hs.s = [mx, y2]; }
  if (b.h * z > 40) { hs.e = [x2, my]; hs.w = [x1, my]; }
  return hs;
}
function drawSelection() {
  const z = state.cam.zoom, pad = 6 / z;
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1 / z;
  if (bindHover) {
    const b = bounds(bindHover);
    ctx.lineWidth = 2 / z;
    ctx.setLineDash([6 / z, 4 / z]);
    ctx.strokeRect(b.x - 8 / z, b.y - 8 / z, b.w + 16 / z, b.h + 16 / z);
    ctx.setLineDash([]);
    ctx.lineWidth = 1 / z;
  }
  // Everyone else's selection, in their color.
  for (const p of peers.values()) {
    if (p.file !== current || !p.sel?.length) continue;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2 / z;
    for (const id of p.sel) {
      const e = findEl(id);
      if (!e) continue;
      const b = bounds(e);
      ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    }
  }
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1 / z;
  const sel = selectedEls();
  if (!sel.length || editing) { ctx.restore(); return; }
  if (sel.length === 1 && LINEAR.has(sel[0].type)) {
    const e = sel[0];
    for (const i of [0, e.points.length - 1]) {
      const bound = i === 0 ? e.start : e.end;
      ctx.beginPath();
      ctx.arc(e.x + e.points[i][0], e.y + e.points[i][1], 5 / z, 0, Math.PI * 2);
      ctx.fillStyle = bound ? ACCENT : '#fff';
      ctx.fill();
      ctx.stroke();
    }
  } else {
    if (sel.length > 1) {
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([3 / z, 3 / z]);
      for (const e of sel) { const b = bounds(e); ctx.strokeRect(b.x - pad / 2, b.y - pad / 2, b.w + pad, b.h + pad); }
      ctx.globalAlpha = 1;
    }
    const b = unionBounds(sel);
    ctx.setLineDash(sel.length > 1 ? [5 / z, 4 / z] : []);
    ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    ctx.setLineDash([]);
    const s = 8 / z;
    ctx.fillStyle = '#fff';
    for (const [hx, hy] of Object.values(handlePositions(b))) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(hx - s / 2, hy - s / 2, s, s, 2 / z); else ctx.rect(hx - s / 2, hy - s / 2, s, s);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}
function drawGrid() {
  const z = state.cam.zoom;
  let step = 20;
  while (step * z < 10) step *= 5;
  const gs = step * z;
  const ox = -(((state.cam.x * z) % gs) + gs) % gs, oy = -(((state.cam.y * z) % gs) + gs) % gs;
  const i0 = Math.ceil(state.cam.x / step), j0 = Math.ceil(state.cam.y / step);
  ctx.lineWidth = 1;
  for (let i = 0, x = ox; x < view.w; x += gs, i++) {
    ctx.strokeStyle = (i0 + i) % 5 === 0 ? 'rgba(0,0,0,.09)' : 'rgba(0,0,0,.045)';
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, view.h); ctx.stroke();
  }
  for (let j = 0, y = oy; y < view.h; y += gs, j++) {
    ctx.strokeStyle = (j0 + j) % 5 === 0 ? 'rgba(0,0,0,.09)' : 'rgba(0,0,0,.045)';
    ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(view.w, Math.round(y) + 0.5); ctx.stroke();
  }
}

let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(render);
}
function render() {
  renderQueued = false;
  syncBindings();
  const dpr = window.devicePixelRatio || 1;
  const { zoom, x, y } = state.cam;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, view.w, view.h);
  if (state.grid) drawGrid();
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, -x * zoom * dpr, -y * zoom * dpr);
  const vb = { x, y, w: view.w / zoom, h: view.h / zoom }, m = 60;
  for (const e of state.elements) {
    const b = bounds(e);
    if (b.x > vb.x + vb.w + m || b.y > vb.y + vb.h + m || b.x + b.w < vb.x - m || b.y + b.h < vb.y - m) continue;
    drawElement(ctx, rc, e);
  }
  drawSelection();
  if (action?.type === 'marquee') {
    const r = rectFrom(action.start, action.cur);
    ctx.fillStyle = 'rgba(79,107,237,.08)';
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1 / zoom;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }
  $('#hint').textContent = state.elements.length || action ? '' : HINTS[state.tool] || '';
  if (outlineDirty) renderOutline();
  positionCursors();
}

function resize() {
  const r = $('#stage').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  view = { w: r.width, h: r.height };
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  render();
}
new ResizeObserver(resize).observe($('#stage'));

// ───────────────────────── camera ─────────────────────────
const toWorld = s => ({ x: s.x / state.cam.zoom + state.cam.x, y: s.y / state.cam.zoom + state.cam.y });
function pointerPos(ev) {
  const r = canvas.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}
function zoomAt(z, s = { x: view.w / 2, y: view.h / 2 }) {
  z = clamp(z, 0.1, 30);
  const w = toWorld(s);
  state.cam.zoom = z;
  state.cam.x = w.x - s.x / z;
  state.cam.y = w.y - s.y / z;
  afterCameraChange();
}
function zoomStep(dir) {
  const steps = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 30];
  const z = state.cam.zoom;
  const next = dir > 0 ? steps.find(s => s > z + 0.001) : [...steps].reverse().find(s => s < z - 0.001);
  zoomAt(next ?? z);
}
function fitToContent(els = state.selected.size ? selectedEls() : state.elements) {
  const b = unionBounds(els);
  if (!b) { state.cam = { x: -view.w / 2, y: -view.h / 2, zoom: 1 }; afterCameraChange(); return; }
  const pad = 90;
  // Leave room for the outline panel on the right when it is open.
  const right = $('#outline').classList.contains('hidden') ? 0 : 280;
  const vw = view.w - right;
  const z = clamp(Math.min((vw - pad * 2) / Math.max(b.w, 1), (view.h - pad * 2) / Math.max(b.h, 1)), 0.1, 1);
  state.cam = { zoom: z, x: b.x + b.w / 2 - vw / 2 / z, y: b.y + b.h / 2 - view.h / 2 / z };
  afterCameraChange();
}
function centerOn(e) {
  const c = centerOf(bounds(e));
  state.cam.x = c.x - view.w / 2 / state.cam.zoom;
  state.cam.y = c.y - view.h / 2 / state.cam.zoom;
  afterCameraChange();
}
let camTimer = null;
function afterCameraChange() {
  $('#zoomLabel').textContent = Math.round(state.cam.zoom * 100) + '%';
  positionEditor();
  requestRender();
  clearTimeout(camTimer);
  camTimer = setTimeout(() => {
    try { if (current) localStorage.setItem('inkboard.cam:' + current, JSON.stringify(state.cam)); } catch { /* ignore */ }
  }, 300);
}
function loadCam(path) {
  try {
    const c = JSON.parse(localStorage.getItem('inkboard.cam:' + path));
    return c && isFinite(c.zoom) && isFinite(c.x) && isFinite(c.y) ? c : null;
  } catch { return null; }
}

// ───────────────────────── history ─────────────────────────
// Undo only covers *your* changes, per element — undoing never reverts someone else's work.
const ser = e => JSON.stringify(e, (k, v) => (k === 'version' ? undefined : v));
const snapshot = () => ({ map: new Map(state.elements.map(e => [e.id, ser(e)])), order: state.elements.map(e => e.id) });
let committed = new Map(), committedOrder = [];
let undoStack = [], redoStack = [];
function resetHistory() {
  syncBindings();
  ({ map: committed, order: committedOrder } = snapshot());
  undoStack = []; redoStack = [];
  resetSent();
  updateUndoButtons();
  markOutline();
}
// Accept the current elements as the new baseline without recording an undo step (remote changes).
function absorb() {
  syncBindings();
  ({ map: committed, order: committedOrder } = snapshot());
  resetSent();
  markOutline();
}
function commit({ save = true } = {}) {
  syncBindings();
  const { map, order } = snapshot();
  const before = new Map(), after = new Map();
  for (const [id, v] of map) if (committed.get(id) !== v) { before.set(id, committed.get(id) ?? null); after.set(id, v); }
  for (const [id, v] of committed) if (!map.has(id)) { before.set(id, v); after.set(id, null); }
  const orderChanged = order.join('\n') !== committedOrder.join('\n');
  if (!after.size && !orderChanged) return;
  undoStack.push({ before, after, orderBefore: committedOrder, orderAfter: order });
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  committed = map; committedOrder = order;
  updateUndoButtons();
  markOutline();
  if (save) saveSoon();
}
function applyRecord(rec, order) {
  const map = new Map(state.elements.map(e => [e.id, e]));
  for (const [id, v] of rec) {
    if (v == null) map.delete(id);
    else { const e = JSON.parse(v); e.version = (map.get(id)?.version || 0) + 1; map.set(id, e); }
  }
  const ids = order.filter(id => map.has(id)), seen = new Set(ids);
  for (const id of map.keys()) if (!seen.has(id)) ids.push(id);
  state.elements = ids.map(id => map.get(id));
  ({ map: committed, order: committedOrder } = snapshot());
  const live = new Set(ids);
  state.selected = new Set([...state.selected].filter(id => live.has(id)));
  updateUndoButtons(); markOutline(); syncProps(); requestRender();
  saveSoon();
}
function undo() { if (editing) commitText(); const step = undoStack.pop(); if (!step) return; redoStack.push(step); applyRecord(step.before, step.orderBefore); }
function redo() { const step = redoStack.pop(); if (!step) return; undoStack.push(step); applyRecord(step.after, step.orderAfter); }
function updateUndoButtons() {
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}

// ───────────────────────── tools & cursor ─────────────────────────
function setTool(t) {
  if (!HINTS[t]) return;
  state.tool = t;
  if (t !== 'select') state.selected.clear();
  $$('.tool[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  syncProps();
  updateCursor();
  requestRender();
}
function toggleLock() {
  state.locked = !state.locked;
  $('#lockBtn').classList.toggle('active', state.locked);
  toast(state.locked ? 'Tool stays active after drawing' : 'Tool resets to select after drawing');
}
const RESIZE_CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
function updateCursor(p = hoverPoint) {
  let c = 'default';
  if (spaceDown || state.tool === 'hand') c = action?.type === 'pan' ? 'grabbing' : 'grab';
  else if (state.tool === 'text') c = 'text';
  else if (state.tool === 'eraser') c = 'cell';
  else if (state.tool !== 'select') c = 'crosshair';
  else if (p) {
    const h = hitHandle(p);
    if (h) c = h.kind === 'point' ? 'move' : RESIZE_CURSORS[h.handle];
    else {
      const t = hitTest(p);
      if (t && todoCheckAt(t, p) >= 0) c = 'pointer';
      else if (t || insideSelection(p)) c = 'move';
    }
  }
  canvas.style.cursor = c;
}
function hitHandle(p) {
  const sel = selectedEls();
  if (!sel.length || editing) return null;
  const r = 8 / state.cam.zoom;
  if (sel.length === 1 && LINEAR.has(sel[0].type)) {
    const e = sel[0];
    for (const idx of [e.points.length - 1, 0]) {
      if (Math.hypot(p.x - e.x - e.points[idx][0], p.y - e.y - e.points[idx][1]) <= r) return { kind: 'point', idx };
    }
    return null;
  }
  for (const [k, [hx, hy]] of Object.entries(handlePositions(unionBounds(sel)))) {
    if (Math.abs(p.x - hx) <= r && Math.abs(p.y - hy) <= r) return { kind: 'resize', handle: k };
  }
  return null;
}
const insideSelection = p => state.selected.size > 0 && inRect(p, unionBounds(selectedEls()));

// ───────────────────────── pointer interaction ─────────────────────────
canvas.addEventListener('pointerdown', ev => {
  closeMenu();
  if (editing) commitText();
  const s = pointerPos(ev), p = toWorld(s);
  hoverPoint = p;
  canvas.setPointerCapture(ev.pointerId);
  if (ev.button === 1 || (ev.button === 0 && (spaceDown || state.tool === 'hand'))) {
    action = { type: 'pan', s, cam: { ...state.cam } };
    updateCursor();
    return;
  }
  if (ev.button !== 0) return;
  const t = state.tool;
  if (t === 'select') return selectDown(ev, p);
  if (t === 'eraser') { action = { type: 'erase', removed: false }; eraseAt(p); return; }
  if (t === 'text') {
    ev.preventDefault();
    const el = createElement('text', p.x, p.y - state.style.fontSize * LINE_H / 2);
    state.elements.push(el);
    startEdit(el, 'text');
    if (!state.locked) setTool('select');
    return;
  }
  const el = createElement(t, p.x, p.y);
  state.elements.push(el);
  state.selected.clear();
  action = { type: 'create', el, start: p, from: LINEAR.has(t) ? shapeAt(p) : null };
  requestRender();
});

function selectDown(ev, p) {
  const h = hitHandle(p);
  if (h) {
    const sel = selectedEls();
    if (h.kind === 'point') action = { type: 'point', el: sel[0], idx: h.idx, moved: false };
    else action = { type: 'resize', handle: h.handle, start: p, ob: unionBounds(sel), orig: sel.map(e => ({ e, o: structuredClone(e) })), moved: false };
    return;
  }
  const hit = hitTest(p);
  const box = ev.shiftKey ? -1 : todoCheckAt(hit, p);
  if (box >= 0) {
    toggleTodo(hit, box);
    state.selected = new Set([hit.id]);
    commit(); syncProps(); requestRender();
    return;
  }
  if (hit || insideSelection(p)) {
    if (hit && ev.shiftKey) {
      if (state.selected.has(hit.id)) { state.selected.delete(hit.id); syncProps(); requestRender(); return; }
      state.selected.add(hit.id);
    } else if (hit && !state.selected.has(hit.id)) {
      state.selected = new Set([hit.id]);
    }
    if (ev.altKey) duplicateSelection(0, false);
    action = { type: 'move', start: p, moved: false, orig: selectedEls().map(e => ({ e, x: e.x, y: e.y })) };
  } else {
    if (!ev.shiftKey) state.selected.clear();
    action = { type: 'marquee', start: p, cur: p, base: new Set(state.selected) };
  }
  syncProps();
  requestRender();
}

canvas.addEventListener('pointermove', ev => {
  const s = pointerPos(ev), p = toWorld(s);
  hoverPoint = p;
  $('#statusPos').textContent = `x ${round(p.x)}, y ${round(p.y)}`;
  sendPresence();
  if (!action) { updateCursor(p); return; }
  const a = action;
  switch (a.type) {
    case 'pan':
      state.cam.x = a.cam.x - (s.x - a.s.x) / state.cam.zoom;
      state.cam.y = a.cam.y - (s.y - a.s.y) / state.cam.zoom;
      positionEditor();
      break;
    case 'create':
      if (a.el.type === 'freedraw' && ev.getCoalescedEvents) {
        for (const ce of ev.getCoalescedEvents()) updateCreate(a, toWorld(pointerPos(ce)), ev);
      } else updateCreate(a, p, ev);
      break;
    case 'move': {
      let dx = p.x - a.start.x, dy = p.y - a.start.y;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (!a.moved && (dx || dy)) detachArrows(a.orig.map(o => o.e));
      for (const o of a.orig) { o.e.x = o.x + dx; o.e.y = o.y + dy; }
      a.moved = a.moved || dx !== 0 || dy !== 0;
      break;
    }
    case 'resize':
      if (!a.moved) { detachArrows(a.orig.map(o => o.e)); a.moved = true; }
      applyResize(a, p, ev.shiftKey);
      break;
    case 'point': {
      const e = a.el;
      const key = a.idx === 0 ? 'start' : 'end';
      if (!a.moved) { e[key] = null; a.moved = true; }
      const [ax, ay] = e.points[a.idx === 0 ? e.points.length - 1 : 0];
      let dx = p.x - e.x - ax, dy = p.y - e.y - ay;
      if (ev.shiftKey) [dx, dy] = snapAngle(dx, dy);
      e.points[a.idx] = [ax + dx, ay + dy];
      e.version++;
      bindHover = shapeAt(p, e.id);
      break;
    }
    case 'marquee': {
      a.cur = p;
      const r = rectFrom(a.start, p);
      state.selected = new Set(a.base);
      for (const e of state.elements) {
        const b = bounds(e);
        if (b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h) state.selected.add(e.id);
      }
      break;
    }
    case 'erase': eraseAt(p); break;
  }
  if (a.type !== 'pan' && a.type !== 'marquee') liveSend();
  requestRender();
});

function updateCreate(a, p, ev) {
  const e = a.el;
  let dx = p.x - a.start.x, dy = p.y - a.start.y;
  if (BOX.has(e.type)) {
    if (ev.shiftKey) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
    e.w = dx; e.h = e.type === 'todo' ? todoLayout(e).h : dy;
  } else if (LINEAR.has(e.type)) {
    if (ev.shiftKey) [dx, dy] = snapAngle(dx, dy);
    e.points[1] = [dx, dy];
    const over = shapeAt(p);
    bindHover = over && over !== a.from ? over : null;
  } else if (e.type === 'freedraw') {
    const last = e.points[e.points.length - 1];
    const nx = p.x - e.x, ny = p.y - e.y;
    if (Math.hypot(nx - last[0], ny - last[1]) < 1.5 / state.cam.zoom) return;
    e.points.push([nx, ny]);
  }
  e.version++;
}

function applyResize(a, p, keepRatio) {
  const { ob, handle } = a;
  const dx = p.x - a.start.x, dy = p.y - a.start.y;
  let x1 = ob.x, y1 = ob.y, x2 = ob.x + ob.w, y2 = ob.y + ob.h;
  if (handle.includes('w')) x1 += dx;
  if (handle.includes('e')) x2 += dx;
  if (handle.includes('n')) y1 += dy;
  if (handle.includes('s')) y2 += dy;
  let sx = ob.w ? (x2 - x1) / ob.w : 1, sy = ob.h ? (y2 - y1) / ob.h : 1;
  const onlyText = a.orig.every(({ o }) => o.type === 'text');
  if ((keepRatio || onlyText) && handle.length === 2) {
    const m = Math.max(Math.abs(sx), Math.abs(sy));
    sx = Math.sign(sx || 1) * m; sy = Math.sign(sy || 1) * m;
    if (handle.includes('w')) x1 = x2 - ob.w * sx;
    if (handle.includes('n')) y1 = y2 - ob.h * sy;
  }
  const tx = X => x1 + (X - ob.x) * sx, ty = Y => y1 + (Y - ob.y) * sy;
  for (const { e, o } of a.orig) {
    if (BOX.has(o.type)) {
      e.x = tx(o.x); e.y = ty(o.y); e.w = o.w * sx; e.h = o.h * sy;
      if (o.type === 'todo') { normalize(e); fitTodo(e); }
    } else if (o.points) {
      e.x = tx(o.x); e.y = ty(o.y);
      e.points = o.points.map(([px, py]) => [px * sx, py * sy]);
    } else if (o.type === 'text') {
      const k = handle === 'e' || handle === 'w' ? Math.abs(sx) : Math.abs(sy);
      e.fontSize = Math.max(4, o.fontSize * k);
      measureText(e);
      const nx = tx(o.x), ny = ty(o.y);
      e.x = sx < 0 ? nx - e.w : nx;
      e.y = sy < 0 ? ny - e.h : ny;
    }
    e.version++;
  }
}

function eraseAt(p) {
  const hit = hitTest(p);
  if (!hit) return;
  removeElements(new Set([hit.id]));
  action.removed = true;
  requestRender();
}

function onPointerUp() {
  if (!action) return;
  const a = action;
  action = null;
  bindHover = null;
  const p = hoverPoint;
  switch (a.type) {
    case 'create': {
      const e = a.el, b = bounds(e);
      if (e.type === 'todo') {
        if (b.w < 10) e.w = DEFAULT_SIZE.todo[0];
        normalize(e);
        fitTodo(e);
      } else if (e.type === 'note' && b.w < 10 && b.h < 10) {
        [e.w, e.h] = DEFAULT_SIZE.note;
        e.version++;
      } else if (e.type !== 'freedraw' && b.w < 3 && b.h < 3) {
        removeElements(new Set([e.id]));
        break;
      }
      normalize(e);
      if (LINEAR.has(e.type)) {
        const to = p && shapeAt(p);
        e.start = a.from?.id || null;
        e.end = to && to !== a.from ? to.id : null;
      }
      if (e.type !== 'freedraw') {
        state.selected = new Set([e.id]);
        if (!state.locked) setTool('select');
      }
      commit();
      if (e.type === 'note' || e.type === 'todo') startEdit(e);
      break;
    }
    case 'move': if (a.moved) commit(); break;
    case 'resize': a.orig.forEach(({ e }) => normalize(e)); commit(); break;
    case 'point': {
      if (a.moved && p) {
        const target = shapeAt(p, a.el.id);
        a.el[a.idx === 0 ? 'start' : 'end'] = target ? target.id : null;
      }
      commit();
      break;
    }
    case 'erase': if (a.removed) commit(); break;
  }
  syncProps();
  updateCursor();
  requestRender();
}
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerUp);
canvas.addEventListener('pointerleave', () => { $('#statusPos').textContent = ''; hoverPoint = null; sendPresence(true); });

canvas.addEventListener('dblclick', ev => {
  if (state.tool !== 'select') return;
  const p = toWorld(pointerPos(ev));
  const hit = hitTest(p);
  if (hit?.type === 'text') return startEdit(hit, 'text');
  if (hit && (BOX.has(hit.type) || LINEAR.has(hit.type))) return startEdit(hit);
  const el = createElement('text', p.x, p.y - state.style.fontSize * LINE_H / 2);
  state.elements.push(el);
  startEdit(el, 'text');
});

canvas.addEventListener('wheel', ev => {
  ev.preventDefault();
  const s = pointerPos(ev);
  const unit = ev.deltaMode === 1 ? 16 : 1;
  if (ev.ctrlKey || ev.metaKey) {
    zoomAt(state.cam.zoom * Math.exp(-ev.deltaY * unit * 0.01), s);
  } else {
    let dx = ev.deltaX * unit, dy = ev.deltaY * unit;
    if (ev.shiftKey && !dx) { dx = dy; dy = 0; }
    state.cam.x += dx / state.cam.zoom;
    state.cam.y += dy / state.cam.zoom;
    afterCameraChange();
  }
}, { passive: false });

// ───────────────────────── text & label editing ─────────────────────────
function startEdit(el, field = el.type === 'text' ? 'text' : el.type === 'todo' ? 'todo' : 'label') {
  if (editing) commitText();
  editing = { el, field };
  state.selected = new Set([el.id]);
  textEditor.value = field === 'todo' ? todoText(el) : el[field] || '';
  textEditor.style.display = 'block';
  textEditor.classList.toggle('card', field === 'todo');
  textEditor.style.whiteSpace = field === 'text' || LINEAR.has(el.type) ? 'pre' : 'pre-wrap';
  positionEditor();
  syncProps();
  requestRender();
  // Focus after the current pointer event so the canvas click doesn't steal it.
  setTimeout(() => { textEditor.focus(); textEditor.select(); }, 0);
}
function positionEditor() {
  if (!editing) return;
  const { el: e, field } = editing, z = state.cam.zoom;
  const fs = e.fontSize || 20, lh = fs * LINE_H;
  let left, top, width, height, align = 'left';
  if (field === 'text') {
    left = e.x; top = e.y; width = Math.max(e.w + fs, 20); height = Math.max(e.h, lh);
  } else if (field === 'todo') {
    left = e.x; top = e.y; width = Math.max(e.w, 240);
    height = Math.max(e.h, (textEditor.value.split('\n').length + 1) * lh + 28);
  } else {
    const L = labelLayout(e, textEditor.value || ' ');
    width = L.w + (LINEAR.has(e.type) ? fs : 2);
    left = e.x + L.x - (L.align === 'center' ? width / 2 : 0);
    top = e.y + L.y;
    height = Math.max(L.lines.length, 1) * L.lh;
    align = L.align;
  }
  Object.assign(textEditor.style, {
    left: (left - state.cam.x) * z + 'px',
    top: (top - state.cam.y) * z + 'px',
    width: width * z + 'px',
    height: height * z + 'px',
    font: `${fs * z}px/${LINE_H} ${fam(e)}`,
    color: e.strokeColor,
    opacity: e.opacity / 100,
    textAlign: align,
  });
}
textEditor.addEventListener('input', () => {
  if (!editing) return;
  const { el, field } = editing;
  if (field === 'todo') { Object.assign(el, parseTodo(textEditor.value, el.title)); fitTodo(el); }
  else el[field] = textEditor.value;
  if (field === 'text') measureText(el);
  el.version++;
  positionEditor();
  liveSend();
  requestRender();
});
textEditor.addEventListener('keydown', ev => {
  ev.stopPropagation();
  if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey))) { ev.preventDefault(); commitText(); }
});
textEditor.addEventListener('blur', () => commitText());

function commitText() {
  if (!editing) return;
  const { el: e, field } = editing;
  editing = null;
  textEditor.style.display = 'none';
  const v = textEditor.value.replace(/\s+$/, '');
  if (field === 'text') {
    e.text = v;
    if (!v.trim()) removeElements(new Set([e.id]));
    else { measureText(e); state.selected = new Set([e.id]); }
  } else if (field === 'todo') {
    Object.assign(e, parseTodo(v, e.title));
    fitTodo(e);
    state.selected = new Set([e.id]);
  } else {
    e.label = v.trim() ? v : '';
    state.selected = new Set([e.id]);
  }
  textEditor.classList.remove('card');
  e.version++;
  commit();
  syncProps();
  requestRender();
}

// ───────────────────────── edit commands ─────────────────────────
function deleteSelected() {
  if (!state.selected.size) return;
  removeElements(new Set(state.selected));
  commit(); syncProps(); requestRender();
}
function duplicateSelection(offset = 16, doCommit = true) {
  const sel = selectedEls();
  if (!sel.length) return;
  const taken = new Set(state.elements.map(e => e.id));
  const idMap = new Map();
  const clones = sel.map(e => {
    const c = { ...structuredClone(e), id: nextId(e.type, taken), x: e.x + offset, y: e.y + offset };
    delete c.by;
    taken.add(c.id);
    idMap.set(e.id, c.id);
    return c;
  });
  for (const c of clones) if (LINEAR.has(c.type)) { c.start = idMap.get(c.start) || null; c.end = idMap.get(c.end) || null; }
  state.elements.push(...clones);
  state.selected = new Set(clones.map(c => c.id));
  if (doCommit) { commit(); syncProps(); requestRender(); }
}
function selectAll() {
  setTool('select');
  state.selected = new Set(state.elements.map(e => e.id));
  syncProps(); requestRender();
}
function reorder(kind) {
  const sel = state.selected;
  if (!sel.size) return;
  let els = [...state.elements];
  if (kind === 'to-front') els = [...els.filter(e => !sel.has(e.id)), ...els.filter(e => sel.has(e.id))];
  else if (kind === 'to-back') els = [...els.filter(e => sel.has(e.id)), ...els.filter(e => !sel.has(e.id))];
  else if (kind === 'forward') {
    for (let i = els.length - 2; i >= 0; i--) if (sel.has(els[i].id) && !sel.has(els[i + 1].id)) [els[i], els[i + 1]] = [els[i + 1], els[i]];
  } else if (kind === 'backward') {
    for (let i = 1; i < els.length; i++) if (sel.has(els[i].id) && !sel.has(els[i - 1].id)) [els[i], els[i - 1]] = [els[i - 1], els[i]];
  }
  state.elements = els;
  commit(); requestRender();
}
function nudge(dx, dy) {
  const sel = selectedEls();
  detachArrows(sel);
  for (const e of sel) { e.x += dx; e.y += dy; }
  commit(); requestRender();
}
function pasteElements(list, at) {
  const els = sanitize(list, { keepIds: false });
  if (!els.length) return;
  // Re-number against the current drawing so ids stay unique.
  const taken = new Set(state.elements.map(e => e.id));
  const idMap = new Map();
  for (const e of els) { const id = nextId(e.type, taken); taken.add(id); idMap.set(e.id, id); e.id = id; }
  for (const e of els) if (LINEAR.has(e.type)) { e.start = idMap.get(e.start) || null; e.end = idMap.get(e.end) || null; }
  const b = unionBounds(els);
  const target = at || toWorld({ x: view.w / 2, y: view.h / 2 });
  const dx = target.x - (b.x + b.w / 2), dy = target.y - (b.y + b.h / 2);
  for (const e of els) { e.x += dx; e.y += dy; }
  state.elements.push(...els);
  setTool('select');
  state.selected = new Set(els.map(e => e.id));
  commit(); syncProps(); requestRender();
}

// System clipboard so copy/paste works across tabs and drawings.
const clipText = () => JSON.stringify({ type: 'inkboard/clipboard', elements: selectedEls() });
document.addEventListener('copy', ev => {
  if (isTyping(ev.target) || !state.selected.size) return;
  ev.clipboardData.setData('text/plain', clipText());
  ev.preventDefault();
});
document.addEventListener('cut', ev => {
  if (isTyping(ev.target) || !state.selected.size) return;
  ev.clipboardData.setData('text/plain', clipText());
  ev.preventDefault();
  deleteSelected();
});
document.addEventListener('paste', ev => {
  if (isTyping(ev.target)) return;
  const text = ev.clipboardData.getData('text/plain');
  if (!text) return;
  ev.preventDefault();
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data.elements)) { pasteElements(data.elements, hoverPoint); return; }
  } catch { /* plain text */ }
  const p = hoverPoint || toWorld({ x: view.w / 2, y: view.h / 2 });
  const el = createElement('text', p.x, p.y);
  el.text = text.replace(/\r\n/g, '\n');
  measureText(el);
  state.elements.push(el);
  state.selected = new Set([el.id]);
  commit(); syncProps(); requestRender();
});

// ───────────────────────── properties panel ─────────────────────────
const props = $('#props');
function syncProps() {
  const sel = selectedEls();
  updateStatusSel(sel);
  sendPresence();
  markOutline();
  const show = sel.length > 0 || TYPES.has(state.tool);
  props.classList.toggle('hidden', !show);
  if (!show) return;
  const types = new Set(sel.length ? sel.map(e => e.type) : [state.tool]);
  const has = pred => [...types].some(pred);
  const src = { ...state.style, ...(sel[0] || {}) };
  const secs = {
    stroke: true,
    bg: has(t => BOX.has(t)),
    fill: has(t => BOX.has(t)) && src.bgColor !== 'transparent',
    width: has(t => t !== 'text'),
    strokeStyle: has(t => t !== 'text' && t !== 'freedraw'),
    roughness: has(t => t !== 'text' && t !== 'freedraw'),
    font: has(t => t !== 'freedraw'),
    family: has(t => t !== 'freedraw'),
    opacity: true,
    layers: sel.length > 0,
    actions: sel.length > 0,
  };
  for (const [k, v] of Object.entries(secs)) $(`[data-sec="${k}"]`, props).classList.toggle('hidden', !v);
  for (const group of $$('[data-prop]', props)) {
    const key = group.dataset.prop;
    let matched = false;
    for (const b of $$('button[data-val]', group)) {
      const on = String(src[key]) === b.dataset.val;
      b.classList.toggle('active', on);
      matched ||= on;
    }
    const custom = $('.custom', group);
    if (custom) {
      custom.classList.toggle('active', !matched);
      if (/^#[0-9a-f]{6}$/i.test(src[key])) $('input', custom).value = src[key];
    }
  }
  $('#opacity').value = src.opacity;
  $('#opacityVal').textContent = src.opacity + '%';
}
function setProp(key, val, doCommit = true) {
  state.style[key] = val;
  for (const e of selectedEls()) {
    if ((key === 'fontSize' || key === 'fontFamily') && e.type === 'freedraw') continue;
    if (key === 'bgColor' && e.type === 'text') continue;
    e[key] = val;
    if (e.type === 'text') measureText(e);
    e.version++;
  }
  if (editing) positionEditor();
  if (doCommit) { commit(); savePrefs(); }
  syncProps();
  requestRender();
}
props.addEventListener('click', ev => {
  const b = ev.target.closest('button[data-val]');
  if (!b) return;
  const key = b.closest('[data-prop]').dataset.prop;
  setProp(key, isNum(b.dataset.val) ? +b.dataset.val : b.dataset.val);
});
props.addEventListener('mousedown', ev => { if (editing && ev.target.closest('button')) ev.preventDefault(); }); // keep text focus
$$('input[data-color]', props).forEach(inp => {
  inp.addEventListener('input', () => setProp(inp.dataset.color, inp.value, false));
  inp.addEventListener('change', () => setProp(inp.dataset.color, inp.value));
});
$('#opacity').addEventListener('input', ev => setProp('opacity', +ev.target.value, false));
$('#opacity').addEventListener('change', ev => setProp('opacity', +ev.target.value));

// ───────────────────────── storage backends ─────────────────────────
// Both expose the same path-based API. Paths look like "Projects/Roadmap.json".
const parentOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = p => p.slice(p.lastIndexOf('/') + 1);
const joinPath = (dir, name) => (dir ? `${dir}/${name}` : name);
const ancestors = p => { const parts = p.split('/'); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')); };
const displayName = en => (en.type === 'file' ? baseOf(en.path).replace(/\.json$/i, '') : baseOf(en.path));

// Talks to server.js (files on disk) or the Cloudflare worker (shared spaces, live sync).
const ServerBackend = {
  kind: 'disk',
  root: 'boards',
  space: null,   // shared-space id on the hosted version
  ws: false,     // server pushes change events over a WebSocket
  url(endpoint, params = {}) {
    const q = new URLSearchParams(params);
    if (this.space) q.set('space', this.space);
    const qs = q.toString();
    return endpoint + (qs ? '?' + qs : '');
  },
  async call(endpoint, params, opts) {
    const r = await fetch(this.url(endpoint, params), { cache: 'no-store', ...opts });
    if (!r.ok) {
      let msg = r.statusText;
      try { msg = (await r.json()).error || msg; } catch { /* not json */ }
      throw Object.assign(new Error(msg), { status: r.status });
    }
    return r;
  },
  async list() {
    const data = await (await this.call('/api/tree')).json();
    this.root = data.root || this.root;
    return data.entries;
  },
  async read(path) {
    const r = await this.call('/api/file', { path });
    const text = await r.text();
    return { data: JSON.parse(text), mtime: +r.headers.get('x-mtime') };
  },
  // `base` is the mtime this edit started from; the server answers 409 if someone saved in between.
  async write(path, text, base) {
    const params = base != null ? { path, base: String(base) } : { path };
    const r = await this.call('/api/file', params, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: text, keepalive: text.length < 60000,
    });
    return (await r.json()).mtime;
  },
  async mkdir(path) { await this.post('/api/mkdir', { path }); },
  async move(from, to) { await this.post('/api/move', { from, to }); },
  async remove(path) { await this.call('/api/entry', { path }, { method: 'DELETE' }); },
  post(endpoint, body) { return this.call(endpoint, {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); },
};

const LocalBackend = {
  kind: 'browser',
  IDX: 'inkboard.v2.index',
  FILE: 'inkboard.v2.f:',
  idx() {
    try { const v = JSON.parse(localStorage.getItem(this.IDX)); if (v && v.files && Array.isArray(v.folders)) return v; } catch { /* reset */ }
    return { folders: [], files: {} };
  },
  put(i) { localStorage.setItem(this.IDX, JSON.stringify(i)); },
  addFolders(i, paths) { for (const p of paths) if (!i.folders.includes(p)) i.folders.push(p); },
  async list() {
    const i = this.idx();
    return [...i.folders.map(path => ({ path, type: 'folder' })), ...Object.entries(i.files).map(([path, mtime]) => ({ path, type: 'file', mtime }))];
  },
  async read(path) {
    const text = localStorage.getItem(this.FILE + path);
    if (text == null) throw new Error(`not found: ${path}`);
    return { data: JSON.parse(text), mtime: this.idx().files[path] };
  },
  async write(path, text) {
    localStorage.setItem(this.FILE + path, text);
    const i = this.idx();
    i.files[path] = Math.max(Date.now(), (i.files[path] || 0) + 1);
    this.addFolders(i, ancestors(path));
    this.put(i);
    return i.files[path];
  },
  async mkdir(path) { const i = this.idx(); this.addFolders(i, [...ancestors(path), path]); this.put(i); },
  async move(from, to) {
    const i = this.idx();
    const under = p => p === from || p.startsWith(from + '/');
    const exists = p => p in i.files || i.folders.includes(p);
    if (from.toLowerCase() !== to.toLowerCase() && exists(to)) throw new Error(`already exists: ${to}`);
    for (const p of Object.keys(i.files).filter(under)) {
      const np = to + p.slice(from.length);
      localStorage.setItem(this.FILE + np, localStorage.getItem(this.FILE + p));
      localStorage.removeItem(this.FILE + p);
      i.files[np] = i.files[p];
      delete i.files[p];
    }
    i.folders = i.folders.map(p => (under(p) ? to + p.slice(from.length) : p));
    this.addFolders(i, ancestors(to));
    this.put(i);
  },
  async remove(path) {
    const i = this.idx();
    const under = p => p === path || p.startsWith(path + '/');
    for (const p of Object.keys(i.files).filter(under)) { localStorage.removeItem(this.FILE + p); delete i.files[p]; }
    i.folders = i.folders.filter(p => !under(p));
    this.put(i);
  },
};

const newSpaceId = () => {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return [...b].map(x => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join('');
};
let createdSpace = false;
// Server with spaces (hosted) → shared space from ?space=, else your last one, else a new one.
async function detectBackend() {
  if (location.protocol === 'file:') return LocalBackend;
  const fromUrl = new URLSearchParams(location.search).get('space');
  let space = fromUrl || readStr('inkboard.space');
  const probe = sp => fetch('/api/tree' + (sp ? '?space=' + encodeURIComponent(sp) : ''), { cache: 'no-store' });
  try {
    let r = await probe(space);
    if (r.status === 400 && !fromUrl) {
      space = newSpaceId();
      createdSpace = true;
      r = await probe(space);
    }
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return LocalBackend;
    const info = await r.json();
    ServerBackend.space = info.spaces ? space : null;
    ServerBackend.ws = !!info.ws;
    if (ServerBackend.space) try { localStorage.setItem('inkboard.space', space); } catch { /* ignore */ }
    return ServerBackend;
  } catch { /* no server */ }
  return LocalBackend;
}
function readStr(key) { try { return localStorage.getItem(key); } catch { return null; } }
// Shareable address of what is on screen.
function shareUrl() {
  const url = new URL(location.origin + location.pathname);
  if (backend.space) url.searchParams.set('space', backend.space);
  if (current) url.searchParams.set('file', current);
  return url.toString();
}
function syncUrl() { history.replaceState(null, '', shareUrl()); }

// ───────────────────────── file system ─────────────────────────
let backend = LocalBackend;
let entries = new Map();     // path → { path, type, mtime }
let treeSig = '';
let current = null;          // path of the open drawing
let lastMtime = null;        // mtime of the version we have loaded/saved
let dirty = false;
let pendingSaves = 0;
let saveChain = Promise.resolve();
let saveTimer = null;
let activeFolder = '';
const closed = new Set(readJSON('inkboard.closed', []));

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const saveClosed = () => { try { localStorage.setItem('inkboard.closed', JSON.stringify([...closed])); } catch { /* ignore */ } };
const cleanName = n => String(n ?? '').trim().replace(/[\\/]+/g, '-').replace(/^\.+/, '').replace(/\.json$/i, '').slice(0, 120);
const sigOf = list => list.map(x => `${x.path}|${x.mtime ?? ''}`).sort().join('\n');

// Snapshot of each element as last synced with storage, used to merge concurrent edits.
let baseSnap = new Map();
// Comparison key that ignores fields we recompute locally (version, bound arrow geometry).
function sig(e) {
  const { version, ...rest } = e;
  if (LINEAR.has(e.type) && e.start && e.end) delete rest.points;
  return JSON.stringify(rest);
}
const snapBase = els => { baseSnap = new Map(els.map(e => [e.id, sig(e)])); };
// Three-way merge by element id: start from their version, re-apply what we changed since the base.
function mergeElements(remote, local) {
  const localMap = new Map(local.map(e => [e.id, e]));
  const changed = new Set(local.filter(e => baseSnap.get(e.id) !== sig(e)).map(e => e.id));
  const deleted = new Set([...baseSnap.keys()].filter(id => !localMap.has(id)));
  const out = remote.filter(e => !deleted.has(e.id)).map(e => (changed.has(e.id) ? localMap.get(e.id) : e));
  const have = new Set(out.map(e => e.id));
  for (const e of local) if (changed.has(e.id) && !have.has(e.id)) out.push(e);
  return out;
}

const serialize = els =>
  '{\n  "type": "inkboard",\n  "version": 2,\n  "elements": [' +
  (els.length ? '\n' + els.map(e => '    ' + JSON.stringify(e)).join(',\n') + '\n  ' : '') +
  ']\n}\n';

async function refreshTree() {
  const list = await backend.list();
  treeSig = sigOf(list);
  entries = new Map(list.map(x => [x.path, x]));
  renderTree();
}
function childrenOf(dir) {
  return [...entries.values()]
    .filter(x => parentOf(x.path) === dir)
    .sort((a, b) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : displayName(a).localeCompare(displayName(b), undefined, { numeric: true, sensitivity: 'base' })));
}
function uniquePath(dir, base, type, except) {
  const ext = type === 'file' ? '.json' : '';
  const taken = new Set([...entries.keys()].filter(p => p !== except).map(p => p.toLowerCase()));
  let name = base, i = 2;
  while (taken.has(joinPath(dir, name + ext).toLowerCase())) name = `${base} ${i++}`;
  return joinPath(dir, name + ext);
}
// Accepts "Folder/Name", "Folder/Name.json", or a unique drawing name anywhere in the tree.
function resolvePath(p, type = 'file') {
  p = String(p ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!p) return null;
  const cands = type === 'file' ? [p, p + '.json'] : [p];
  for (const c of cands) if (entries.get(c)?.type === type) return c;
  const lower = p.toLowerCase().replace(/\.json$/, '');
  const byName = [...entries.values()].filter(x => x.type === type && (displayName(x).toLowerCase() === lower || x.path.toLowerCase().replace(/\.json$/, '') === lower));
  return byName.length === 1 ? byName[0].path : null;
}
const targetFolder = () => (activeFolder && entries.get(activeFolder)?.type === 'folder' ? activeFolder : current ? parentOf(current) : '');

async function openFile(path) {
  if (editing) commitText();
  await flushSave();
  let res;
  try { res = await backend.read(path); }
  catch (err) { toast(`Couldn’t open “${path}”: ${err.message}`); return false; }
  current = path;
  lastMtime = res.mtime;
  dirty = false;
  state.elements = sanitize(res.data?.elements, { keepIds: true });
  snapBase(state.elements);
  state.selected = new Set();
  action = null;
  lastPlaced = null;
  cache.clear();
  activeFolder = parentOf(path);
  ancestors(path).forEach(p => closed.delete(p));
  saveClosed();
  resetHistory();
  try { localStorage.setItem('inkboard.current', path); } catch { /* ignore */ }
  syncUrl();
  renderTree(); updateTitle(); syncProps();
  const cam = loadCam(path);
  if (cam) { state.cam = cam; afterCameraChange(); } else fitToContent(state.elements);
  setStatus(savedLabel());
  requestRender();
  sendPresence(true);
  await normalizeStored(path, res);
  return true;
}
// Files written by hand or by agents may lack ids; store the normalized version so live edits line up.
async function normalizeStored(path, res) {
  const raw = Array.isArray(res.data?.elements) ? res.data.elements : [];
  if (backend === LocalBackend || path !== current) return;
  if (raw.length === state.elements.length && raw.every((r, i) => r?.id === state.elements[i].id)) return;
  try {
    lastMtime = await backend.write(path, serialize(state.elements), res.mtime);
    resetSent();
  } catch { /* someone else saved first; their version will arrive */ }
}
async function openFallback() {
  const files = [...entries.values()].filter(x => x.type === 'file').sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  if (files.length) await openFile(files[0].path);
  else await newFile('', 'Untitled');
}
function saveSoon() {
  if (liveReady()) { liveSend(); setStatus('Live'); return; }
  dirty = true;
  setStatus('Editing…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveCurrent, 400);
}
function saveCurrent() {
  clearTimeout(saveTimer);
  if (!current || !dirty) return saveChain;
  syncBindings();
  const path = current, saved = [...state.elements], text = serialize(saved);
  dirty = false;
  pendingSaves++;
  setStatus('Saving…');
  saveChain = saveChain.then(async () => {
    try {
      let m, merged = false;
      try {
        m = await backend.write(path, text, path === current ? lastMtime : undefined);
        if (path === current) snapBase(saved);
      } catch (err) {
        if (err.status !== 409 || path !== current) throw err;
        // Someone else saved this drawing meanwhile: merge their version with ours and save that.
        const res = await backend.read(path);
        const els = mergeElements(sanitize(res.data?.elements, { keepIds: true }), state.elements);
        state.elements = els;
        cache.clear();
        const ids = new Set(els.map(e => e.id));
        state.selected = new Set([...state.selected].filter(id => ids.has(id)));
        absorb();
        m = await backend.write(path, serialize(els), res.mtime);
        snapBase(els);
        merged = true;
        syncProps();
        requestRender();
      }
      if (path === current) lastMtime = m;
      const en = entries.get(path);
      if (en) en.mtime = m;
      setStatus(merged ? 'Merged with others’ changes' : savedLabel());
    } catch (err) {
      if (path === current) dirty = true;
      setStatus('Not saved!');
      toast(`Couldn’t save: ${err.message}`);
    } finally {
      pendingSaves--;
    }
  });
  return saveChain;
}
async function flushSave() {
  if (dirty) saveCurrent();
  await saveChain;
}
async function newFile(dir = targetFolder(), name = 'Untitled', elements = []) {
  await flushSave();
  if (dir && entries.get(dir)?.type !== 'folder') await backend.mkdir(dir);
  const path = uniquePath(dir, cleanName(name) || 'Untitled', 'file');
  await backend.write(path, serialize(elements));
  await refreshTree();
  await openFile(path);
  return path;
}
async function newFolder(dir = targetFolder(), name = 'New folder') {
  const path = uniquePath(dir, cleanName(name) || 'New folder', 'folder');
  await backend.mkdir(path);
  activeFolder = path;
  await refreshTree();
  return path;
}
async function movePath(from, to) {
  if (from === to) return to;
  if (to.startsWith(from + '/')) throw new Error('Can’t move a folder into itself');
  await flushSave();
  await backend.move(from, to);
  const remap = p => (p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  if (current) {
    const nc = remap(current);
    if (nc !== current) {
      current = nc;
      afterCameraChange();
      try { localStorage.setItem('inkboard.current', current); } catch { /* ignore */ }
      syncUrl();
    }
  }
  activeFolder = remap(activeFolder);
  for (const p of [...closed]) { const np = remap(p); if (np !== p) { closed.delete(p); closed.add(np); } }
  saveClosed();
  await refreshTree();
  lastMtime = entries.get(current)?.mtime ?? lastMtime;
  updateTitle();
  return to;
}
async function renamePath(path, newName) {
  const en = entries.get(path);
  const name = cleanName(newName);
  if (!en || !name) { renderTree(); updateTitle(); return path; }
  const dir = parentOf(path);
  const wanted = joinPath(dir, en.type === 'file' ? name + '.json' : name);
  if (wanted === path) { renderTree(); updateTitle(); return path; }
  const to = wanted.toLowerCase() === path.toLowerCase() ? wanted : uniquePath(dir, name, en.type, path);
  return movePath(path, to);
}
async function moveInto(path, folder) {
  const en = entries.get(path);
  if (!en || parentOf(path) === folder) return path;
  const to = uniquePath(folder, displayName(en), en.type);
  const res = await movePath(path, to);
  toast(`Moved “${displayName(en)}” to ${folder || 'the top level'}`);
  return res;
}
async function deletePath(path, ask = true) {
  const en = entries.get(path);
  if (!en) throw new Error(`Not found: ${path}`);
  if (ask) {
    const files = [...entries.values()].filter(x => x.type === 'file' && x.path.startsWith(path + '/')).length;
    const msg = en.type === 'folder'
      ? `Delete folder “${displayName(en)}”${files ? ` and its ${files} drawing${files > 1 ? 's' : ''}` : ''}? This can’t be undone.`
      : `Delete “${displayName(en)}”? This can’t be undone.`;
    if (!confirm(msg)) return false;
  }
  const hitsCurrent = current && (current === path || current.startsWith(path + '/'));
  if (hitsCurrent) { clearTimeout(saveTimer); dirty = false; await saveChain; }
  await backend.remove(path);
  await refreshTree();
  if (hitsCurrent) { current = null; await openFallback(); }
  return true;
}

// ───────────── real-time collaboration ─────────────
// The hosted server relays element edits (~30/s while dragging) and everyone's cursor over one WebSocket.
let socket = null, wsLive = false, wsRetry = 0, lastPoll = 0;
const peers = new Map();   // id → { id, name, color, file, x, y, sel, seen }
const PEER_COLORS = ['#e8590c', '#1c7ed6', '#2f9e44', '#ae3ec9', '#f08c00', '#0c8599', '#e03131', '#5f3dc4'];
const me = loadMe();
function loadMe() {
  const fromUrl = new URLSearchParams(location.search).get('name');
  const saved = readJSON('inkboard.me', null);
  const adj = ['Swift', 'Calm', 'Bright', 'Clever', 'Quiet', 'Bold', 'Lucky', 'Merry', 'Brave', 'Sunny'];
  const animal = ['Otter', 'Fox', 'Panda', 'Koala', 'Heron', 'Lynx', 'Robin', 'Whale', 'Badger', 'Owl'];
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const m = saved?.name ? saved : { name: `${pick(adj)} ${pick(animal)}`, color: pick(PEER_COLORS) };
  if (fromUrl) m.name = fromUrl.slice(0, 40);
  try { localStorage.setItem('inkboard.me', JSON.stringify(m)); } catch { /* ignore */ }
  return m;
}
function setMyName(name) {
  me.name = String(name || '').trim().slice(0, 40) || me.name;
  try { localStorage.setItem('inkboard.me', JSON.stringify(me)); } catch { /* ignore */ }
  renderPeers();
  sendPresence(true);
  return me.name;
}
const liveReady = () => wsLive && socket?.readyState === 1 && !!current;
const wsSend = msg => { if (socket?.readyState === 1) socket.send(JSON.stringify(msg)); };

function connectLive() {
  if (backend !== ServerBackend || !backend.ws || !backend.space) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${proto}://${location.host}/api/ws?space=${encodeURIComponent(backend.space)}`);
  socket.onopen = () => {
    wsRetry = 0; wsLive = true;
    wsSend({ t: 'hello', ...presencePayload() });
    updateStorageLabel();
    poll();
  };
  socket.onmessage = ev => {
    if (ev.data === 'pong') return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    onLiveMessage(msg);
  };
  socket.onclose = () => {
    wsLive = false;
    peers.clear();
    renderPeers();
    updateStorageLabel();
    if (dirty) saveSoon();
    setTimeout(connectLive, Math.min(15000, 500 * 2 ** wsRetry++));
  };
  socket.onerror = () => socket.close();
}
setInterval(() => { if (socket?.readyState === 1) socket.send('ping'); }, 25000);

function onLiveMessage(msg) {
  switch (msg.t) {
    case 'ops': applyRemoteOps(msg); break;
    case 'ack': if (msg.file === current) lastMtime = Math.max(lastMtime || 0, msg.mtime); break;
    case 'peers':
      me.id = msg.you;
      peers.clear();
      for (const p of msg.peers || []) peers.set(p.id, { ...p, seen: Date.now() });
      renderPeers(); requestRender();
      break;
    case 'presence': {
      if (!msg.id || msg.id === me.id) break;
      const prev = peers.get(msg.id);
      peers.set(msg.id, { ...msg, seen: Date.now() });
      if (!prev || prev.name !== msg.name || prev.color !== msg.color || prev.file !== msg.file) renderPeers();
      if (!prev || String(prev.sel) !== String(msg.sel)) requestRender();
      positionCursors();
      break;
    }
    case 'leave': peers.delete(msg.id); renderPeers(); requestRender(); break;
    case 'change': case 'tree': poll(); break;
    case 'error': setStatus(`Sync error: ${msg.message}`); break;
  }
}

// What the server already has, so we only send differences.
let sentMap = new Map(), sentOrder = [];
function resetSent() {
  sentMap = new Map(state.elements.map(e => [e.id, ser(e)]));
  sentOrder = state.elements.map(e => e.id);
}
let lastSend = 0, sendTimer = null;
function liveSend() {
  if (!liveReady()) return;
  const now = performance.now();
  if (now - lastSend < 30) {
    if (!sendTimer) sendTimer = setTimeout(() => { sendTimer = null; liveSend(); }, 30 - (now - lastSend));
    return;
  }
  lastSend = now;
  syncBindings();
  const cur = new Map(), upserts = [], deletes = [];
  for (const e of state.elements) {
    const v = ser(e);
    cur.set(e.id, v);
    if (sentMap.get(e.id) !== v) upserts.push(JSON.parse(v));
  }
  for (const id of sentMap.keys()) if (!cur.has(id)) deletes.push(id);
  const order = state.elements.map(e => e.id);
  const orderChanged = order.join('\n') !== sentOrder.join('\n');
  if (!upserts.length && !deletes.length && !orderChanged) return;
  wsSend({ t: 'ops', file: current, upserts, deletes, order: orderChanged ? order : undefined });
  sentMap = cur;
  sentOrder = order;
}
function applyRemoteOps(msg) {
  if (msg.file !== current) return;
  lastMtime = Math.max(lastMtime || 0, msg.mtime || 0);
  const en = entries.get(current);
  if (en) en.mtime = Math.max(en.mtime || 0, msg.mtime || 0);
  // Never yank an element out from under your own hands.
  const busy = new Set();
  if (editing) busy.add(editing.el.id);
  if (action?.el) busy.add(action.el.id);
  for (const o of action?.orig || []) busy.add(o.e.id);
  const map = new Map(state.elements.map(e => [e.id, e]));
  for (const raw of msg.upserts || []) {
    if (!raw || busy.has(raw.id)) continue;
    const e = fromSpec(raw, new Set(), true);
    if (!e || e.id !== raw.id) continue;
    map.set(e.id, e);
    const v = ser(e);
    committed.set(e.id, v);
    sentMap.set(e.id, v);
  }
  for (const id of msg.deletes || []) {
    if (busy.has(id)) continue;
    map.delete(id); committed.delete(id); sentMap.delete(id);
  }
  const ids = state.elements.map(e => e.id).filter(id => map.has(id)), seen = new Set(ids);
  for (const id of map.keys()) if (!seen.has(id)) ids.push(id);
  if (msg.order) {
    const pos = new Map(msg.order.map((id, i) => [id, i]));
    ids.sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9));
  }
  state.elements = ids.map(id => map.get(id));
  committedOrder = ids.filter(id => committed.has(id));
  sentOrder = ids.filter(id => sentMap.has(id));
  state.selected = new Set([...state.selected].filter(id => map.has(id)));
  markOutline();
  syncProps();
  requestRender();
}

// ───────────── presence: cursors, avatars, selections ─────────────
const presencePayload = () => ({
  name: me.name, color: me.color, file: current,
  x: hoverPoint ? Math.round(hoverPoint.x) : null, y: hoverPoint ? Math.round(hoverPoint.y) : null,
  sel: [...state.selected].slice(0, 20),
});
let lastPresence = 0, presenceTimer = null;
function sendPresence(force) {
  if (!wsLive) return;
  const now = performance.now();
  if (!force && now - lastPresence < 30) {
    if (!presenceTimer) presenceTimer = setTimeout(() => { presenceTimer = null; sendPresence(true); }, 30);
    return;
  }
  lastPresence = now;
  wsSend({ t: 'presence', ...presencePayload() });
}
const initials = n => n.split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const CURSOR_SVG = '<svg viewBox="0 0 24 24"><path d="M4 2.5l15 8.2-6.6 1.9-3 6.3z"/></svg>';
function renderPeers() {
  const box = $('#peers');
  const others = [...peers.values()];
  const shown = others.slice(0, 4);
  box.innerHTML =
    shown.map(p => `<button class="avatar" style="--c:${esc(p.color)}" data-peer="${esc(p.id)}" title="${esc(p.name)}${p.file && p.file !== current ? ` — on ${esc(baseOf(p.file).replace(/\.json$/i, ''))}` : ''} · click to jump to them">${esc(initials(p.name))}${p.file && p.file !== current ? '<i></i>' : ''}</button>`).join('') +
    (others.length > 4 ? `<span class="avatar more">+${others.length - 4}</span>` : '') +
    `<button class="avatar me" style="--c:${esc(me.color)}" data-cmd="rename-me" title="You (${esc(me.name)}) · click to change your name">${esc(initials(me.name))}</button>`;
  box.classList.toggle('hidden', !wsLive);
  // Cursor elements
  const layer = $('#cursors');
  for (const el of [...layer.children]) if (!peers.has(el.dataset.id)) el.remove();
  for (const p of others) {
    let el = layer.querySelector(`[data-id="${CSS.escape(p.id)}"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'cursor';
      el.dataset.id = p.id;
      el.innerHTML = CURSOR_SVG + '<span></span>';
      layer.appendChild(el);
    }
    el.style.setProperty('--c', p.color);
    el.querySelector('span').textContent = p.name;
  }
  positionCursors();
}
function positionCursors() {
  const z = state.cam.zoom, now = Date.now();
  for (const el of $('#cursors').children) {
    const p = peers.get(el.dataset.id);
    const show = p && p.file === current && p.x != null && p.y != null;
    el.classList.toggle('hidden', !show);
    if (!show) continue;
    el.style.transform = `translate(${(p.x - state.cam.x) * z}px, ${(p.y - state.cam.y) * z}px)`;
    el.classList.toggle('idle', now - p.seen > 8000);
  }
}
setInterval(positionCursors, 2000);
$('#peers').addEventListener('click', async ev => {
  const b = ev.target.closest('[data-peer]');
  const p = b && peers.get(b.dataset.peer);
  if (!p) return;
  if (p.file && p.file !== current && entries.has(p.file)) await openFile(p.file);
  if (p.x != null) {
    state.cam.x = p.x - view.w / 2 / state.cam.zoom;
    state.cam.y = p.y - view.h / 2 / state.cam.zoom;
    afterCameraChange();
  }
});
function openNamePopover() {
  const pop = $('#namePop');
  pop.classList.remove('hidden');
  const input = $('#nameInput');
  input.value = me.name;
  input.focus();
  input.select();
}
$('#nameInput').addEventListener('keydown', ev => {
  ev.stopPropagation();
  if (ev.key === 'Enter') { setMyName(ev.target.value); $('#namePop').classList.add('hidden'); }
  if (ev.key === 'Escape') $('#namePop').classList.add('hidden');
});
$('#nameInput').addEventListener('blur', ev => { setMyName(ev.target.value); $('#namePop').classList.add('hidden'); });

// Picks up changes made outside this tab (other people, agents writing files, other tabs).
let polling = false, pollAgain = false;
async function poll() {
  if (document.hidden) return;
  if (polling) { pollAgain = true; return; }
  polling = true;
  lastPoll = Date.now();
  try {
    const list = await backend.list();
    const sig = sigOf(list);
    if (sig !== treeSig) {
      treeSig = sig;
      entries = new Map(list.map(x => [x.path, x]));
      if (!treeEl.querySelector('input')) renderTree();
    }
    if (!current || dirty || pendingSaves || action || editing) return;
    if (!entries.has(current)) {
      toast(`“${baseOf(current)}” was removed`);
      current = null;
      await openFallback();
    } else if ((entries.get(current).mtime || 0) > (lastMtime || 0)) {
      await reloadCurrent();
    }
  } catch { /* offline — try again next tick */ }
  finally {
    polling = false;
    if (pollAgain) { pollAgain = false; poll(); }
  }
}
async function reloadCurrent() {
  const path = current;
  let res;
  try { res = await backend.read(path); }
  catch { lastMtime = entries.get(path)?.mtime; setStatus('File on disk is not valid JSON'); return; }
  if (path !== current || dirty || action || editing) return;
  lastMtime = res.mtime;
  state.elements = sanitize(res.data?.elements, { keepIds: true });
  snapBase(state.elements);
  cache.clear();
  const ids = new Set(state.elements.map(e => e.id));
  state.selected = new Set([...state.selected].filter(id => ids.has(id)));
  absorb();
  syncProps();
  requestRender();
  setStatus(backend.space ? 'Updated live' : 'Updated from disk');
  await normalizeStored(path, res);
}

function setStatus(s) { $('#saveStatus').textContent = s; }
const savedLabel = () => (backend.space ? 'Saved · shared' : backend.kind === 'disk' ? 'Saved' : 'Saved in browser');
function updateTitle() {
  if (!current) return;
  const name = baseOf(current).replace(/\.json$/i, '');
  if (document.activeElement !== titleInput) titleInput.value = name;
  const dir = parentOf(current);
  $('#crumbs').textContent = dir ? dir.replace(/\//g, ' / ') + ' /' : '';
  document.title = `${name} — Inkboard`;
}
function updateStorageLabel() {
  const files = [...entries.values()].filter(x => x.type === 'file').length;
  const el = $('#storage');
  const count = `${files} drawing${files === 1 ? '' : 's'}`;
  if (backend.space) {
    el.innerHTML = `<span class="live-dot${wsLive ? ' on' : ''}"></span>${count} · shared space`;
    el.title = wsLive ? 'Live: everyone with the share link sees changes instantly.' : 'Reconnecting…';
  } else if (backend.kind === 'disk') {
    el.textContent = `${count} · ${backend.root}/ folder`;
    el.title = 'Drawings are JSON files on disk — agents can read and write them directly.';
  } else {
    el.textContent = `${count} · this browser only`;
    el.title = 'Drawings are stored only in this browser. Use the hosted site or `node server.js` to share them.';
  }
  $('#shareBtn').classList.toggle('hidden', backend === LocalBackend);
}
async function copyShareLink() {
  const link = shareUrl();
  try {
    await navigator.clipboard.writeText(link);
    toast('Link copied — anyone with it can see and edit this space live');
  } catch {
    logLines([{ ok: true, text: `Share link: ${link}` }]);
  }
}

// ───────────── tree UI ─────────────
const ICON = {
  chevR: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  chevD: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  folderOpen: '<svg viewBox="0 0 24 24"><path d="M3 17V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/><path d="M3 17l2.4-6.2A2 2 0 0 1 7.3 9.5H21l-2.6 7.7a2 2 0 0 1-1.9 1.3H5a2 2 0 0 1-2-1.5z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 15c1.5-2 3-2 4 0s2.5 2 4 0"/></svg>',
  newfile: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 12v6M9 15h6"/></svg>',
  newfolder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/></svg>',
  rename: '<svg viewBox="0 0 24 24"><path d="M17 3l4 4L8 20H4v-4z"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};
function rowHTML(en, depth, sub) {
  const isF = en.type === 'folder';
  const open = isF && !closed.has(en.path);
  const name = displayName(en);
  const cls = ['row', en.type, en.path === current && 'active', isF && en.path === activeFolder && 'target'].filter(Boolean).join(' ');
  const act = (a, label, icon, extra = '') => `<button data-act="${a}" title="${label}" aria-label="${label} ${esc(name)}" class="${extra}">${icon}</button>`;
  const count = isF ? childrenOf(en.path).length : 0;
  return `<div class="${cls}" data-path="${esc(en.path)}" draggable="true" style="--depth:${depth}" title="${esc(en.path)}" role="treeitem" ${isF ? `aria-expanded="${open}"` : ''}>
    <span class="chev">${isF ? (open ? ICON.chevD : ICON.chevR) : ''}</span>
    <span class="ico">${isF ? (open ? ICON.folderOpen : ICON.folder) : ICON.file}</span>
    <span class="name">${esc(name)}${sub ? `<small>${esc(sub)}</small>` : ''}</span>
    ${isF && count ? `<span class="count">${count}</span>` : ''}
    <span class="acts">${isF ? act('newfile', 'New drawing in', ICON.newfile) + act('newfolder', 'New folder in', ICON.newfolder) : ''}${act('rename', 'Rename', ICON.rename)}${act('delete', 'Delete', ICON.del, 'del')}</span>
  </div>`;
}
function renderTree() {
  const q = searchEl.value.trim().toLowerCase();
  if (q) {
    const hits = [...entries.values()].filter(x => displayName(x).toLowerCase().includes(q))
      .sort((a, b) => (a.type === b.type ? (b.mtime || 0) - (a.mtime || 0) : a.type === 'folder' ? -1 : 1));
    treeEl.innerHTML = hits.length
      ? hits.map(x => rowHTML(x, 0, parentOf(x.path) || 'Top level')).join('')
      : `<div class="empty">No drawings match “${esc(q)}”</div>`;
  } else {
    const build = (dir, depth) => childrenOf(dir).map(x =>
      rowHTML(x, depth) + (x.type === 'folder' && !closed.has(x.path) ? build(x.path, depth + 1) : '')).join('');
    treeEl.innerHTML = build('', 0) || '<div class="empty">No drawings yet.<br/>Create one with the buttons above.</div>';
  }
  updateStorageLabel();
}
const rowFor = path => $$('.row', treeEl).find(r => r.dataset.path === path);
const guard = p => p.catch(err => toast(err.message));

treeEl.addEventListener('click', ev => {
  const row = ev.target.closest('.row');
  if (!row) { activeFolder = ''; renderTree(); return; }
  if (row.querySelector('input')) return;
  const path = row.dataset.path, en = entries.get(path);
  if (!en) return;
  const act = ev.target.closest('[data-act]');
  if (act) {
    switch (act.dataset.act) {
      case 'newfile': guard(newFile(path).then(focusTitle)); break;
      case 'newfolder': guard(newFolder(path).then(startRename)); break;
      case 'rename': startRename(path); break;
      case 'delete': guard(deletePath(path)); break;
    }
    return;
  }
  if (en.type === 'folder') {
    closed.has(path) ? closed.delete(path) : closed.add(path);
    saveClosed();
    activeFolder = path;
    renderTree();
  } else {
    guard(openFile(path));
  }
});
treeEl.addEventListener('dblclick', ev => {
  const row = ev.target.closest('.row');
  if (row && !ev.target.closest('[data-act]') && entries.get(row.dataset.path)?.type === 'file') startRename(row.dataset.path);
});
function startRename(path) {
  const row = rowFor(path);
  if (!row) return;
  const en = entries.get(path);
  const input = document.createElement('input');
  input.value = displayName(en);
  input.setAttribute('aria-label', 'New name');
  $('.name', row).replaceWith(input);
  $('.acts', row)?.remove();
  row.draggable = false;
  input.focus();
  input.select();
  let done = false;
  const finish = ok => {
    if (done) return;
    done = true;
    if (ok) guard(renamePath(path, input.value)); else renderTree();
  };
  input.addEventListener('keydown', ev => {
    ev.stopPropagation();
    if (ev.key === 'Enter') finish(true);
    if (ev.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}
const focusTitle = () => setTimeout(() => { titleInput.focus(); titleInput.select(); }, 0);

// Drag & drop to move drawings between folders.
let dragPath = null;
const clearDrop = () => { $$('.drop', treeEl).forEach(r => r.classList.remove('drop')); treeEl.classList.remove('drop-root'); };
const dropFolderFor = row => {
  const en = row && entries.get(row.dataset.path);
  return en ? (en.type === 'folder' ? en.path : parentOf(en.path)) : '';
};
treeEl.addEventListener('dragstart', ev => {
  const row = ev.target.closest('.row');
  if (!row) return;
  dragPath = row.dataset.path;
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', dragPath);
});
treeEl.addEventListener('dragover', ev => {
  if (!dragPath) return;
  ev.preventDefault();
  clearDrop();
  const dir = dropFolderFor(ev.target.closest('.row'));
  if (dir) rowFor(dir)?.classList.add('drop'); else treeEl.classList.add('drop-root');
});
treeEl.addEventListener('dragleave', ev => { if (!treeEl.contains(ev.relatedTarget)) clearDrop(); });
treeEl.addEventListener('drop', ev => {
  if (!dragPath) return;
  ev.preventDefault();
  const dir = dropFolderFor(ev.target.closest('.row'));
  const from = dragPath;
  dragPath = null;
  clearDrop();
  guard(moveInto(from, dir));
});
treeEl.addEventListener('dragend', () => { dragPath = null; clearDrop(); });
searchEl.addEventListener('input', renderTree);
searchEl.addEventListener('keydown', ev => { if (ev.key === 'Escape') { searchEl.value = ''; renderTree(); searchEl.blur(); } });

titleInput.addEventListener('keydown', ev => {
  if (ev.key === 'Enter') titleInput.blur();
  if (ev.key === 'Escape') { if (current) titleInput.value = baseOf(current).replace(/\.json$/i, ''); titleInput.blur(); }
});
titleInput.addEventListener('blur', () => { if (current) guard(renamePath(current, titleInput.value)); });

// ───────────────────────── import / export ─────────────────────────
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const currentName = () => (current ? baseOf(current).replace(/\.json$/i, '') : 'drawing').replace(/[^\w\- ]+/g, '').trim() || 'drawing';
const exportTargets = () => (state.selected.size ? selectedEls() : state.elements);

function pngCanvas(els, scale = 2) {
  syncBindings();
  const b = unionBounds(els), pad = 24;
  const c = document.createElement('canvas');
  c.width = Math.ceil((b.w + pad * 2) * scale);
  c.height = Math.ceil((b.h + pad * 2) * scale);
  const cx = c.getContext('2d');
  cx.fillStyle = '#ffffff';
  cx.fillRect(0, 0, c.width, c.height);
  cx.scale(scale, scale);
  cx.translate(pad - b.x, pad - b.y);
  const r = rough.canvas(c);
  els.forEach(e => drawElement(cx, r, e));
  return c;
}
function svgString(els) {
  syncBindings();
  const NS = 'http://www.w3.org/2000/svg';
  const b = unionBounds(els), pad = 24, W = b.w + pad * 2, H = b.h + pad * 2;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('xmlns', NS);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const style = document.createElementNS(NS, 'style');
  style.textContent = "@import url('https://fonts.googleapis.com/css2?family=Shantell+Sans:wght@400;600&family=Kalam&family=Inter:wght@400;600&display=swap');";
  svg.appendChild(style);
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);
  const rs = rough.svg(svg);
  const textNode = (lines, x, y, fs, lh, color, anchor, family) => {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('font-family', family);
    t.setAttribute('font-size', fs);
    t.setAttribute('fill', color);
    t.setAttribute('text-anchor', anchor);
    t.setAttribute('dominant-baseline', 'text-before-edge');
    lines.forEach((line, i) => {
      const span = document.createElementNS(NS, 'tspan');
      span.setAttribute('x', x);
      span.setAttribute('y', y + i * lh + fs * 0.1);
      span.textContent = line;
      t.appendChild(span);
    });
    return t;
  };
  for (const e of els) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('transform', `translate(${e.x - b.x + pad} ${e.y - b.y + pad})`);
    if (e.opacity < 100) g.setAttribute('opacity', e.opacity / 100);
    if (e.type === 'text') {
      g.appendChild(textNode(e.text.split('\n'), 0, 0, e.fontSize, e.fontSize * LINE_H, e.strokeColor, 'start', fam(e)));
    } else if (e.type === 'todo') {
      const L = getCache(e).todo;
      for (const d of L ? getCache(e).d : []) g.appendChild(rs.draw(d));
      g.appendChild(textNode(L.titleLines, 16, 14, L.tfs, L.tlh, e.strokeColor, 'start', fam(e)));
      for (const r of L.rows) {
        const t = textNode(r.lines, 44, r.y, L.fs, L.lh, e.strokeColor, 'start', fam(e));
        if (r.done) { t.setAttribute('opacity', 0.5); t.setAttribute('text-decoration', 'line-through'); }
        g.appendChild(t);
      }
    } else if (e.type === 'freedraw') {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', getCache(e).dStr);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', e.strokeColor);
      path.setAttribute('stroke-width', e.strokeWidth * 1.4);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      g.appendChild(path);
    } else {
      if (e.strokeStyle === 'dotted') g.setAttribute('stroke-linecap', 'round');
      for (const d of getCache(e).d) g.appendChild(rs.draw(d));
      const L = getCache(e).label;
      if (L) {
        if (L.bg) {
          const r = document.createElementNS(NS, 'rect');
          r.setAttribute('x', L.x - L.w / 2 - 5); r.setAttribute('y', L.y - 2);
          r.setAttribute('width', L.w + 10); r.setAttribute('height', L.lines.length * L.lh + 4);
          r.setAttribute('fill', '#ffffff');
          g.appendChild(r);
        }
        g.appendChild(textNode(L.lines, L.x, L.y, L.fs, L.lh, e.strokeColor, L.align === 'center' ? 'middle' : 'start', fam(e)));
      }
    }
    svg.appendChild(g);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
}
function exportPNG() {
  const els = exportTargets();
  if (!els.length) return toast('Nothing to export yet');
  pngCanvas(els).toBlob(blob => download(`${currentName()}.png`, blob), 'image/png');
}
function exportSVG() {
  const els = exportTargets();
  if (!els.length) return toast('Nothing to export yet');
  download(`${currentName()}.svg`, new Blob([svgString(els)], { type: 'image/svg+xml' }));
}
function saveJSON() {
  syncBindings();
  download(`${currentName()}.json`, new Blob([serialize(state.elements)], { type: 'application/json' }));
}
async function backupAll() {
  await flushSave();
  const files = {};
  for (const en of entries.values()) {
    if (en.type !== 'file') continue;
    try { files[en.path] = (await backend.read(en.path)).data; } catch { /* skip unreadable */ }
  }
  const folders = [...entries.values()].filter(x => x.type === 'folder').map(x => x.path);
  const data = { type: 'inkboard-backup', version: 2, created: new Date().toISOString(), folders, files };
  download(`inkboard-backup-${new Date().toISOString().slice(0, 10)}.json`, new Blob([JSON.stringify(data)], { type: 'application/json' }));
}
async function importText(text, filename = 'Imported') {
  let data;
  try { data = JSON.parse(text); } catch { toast('That file isn’t valid JSON'); return; }
  if (data?.type === 'inkboard-backup' && data.files) {
    await flushSave();
    const root = await newFolder('', `Backup ${new Date().toISOString().slice(0, 10)}`);
    for (const f of data.folders || []) await backend.mkdir(joinPath(root, f));
    let first = null, count = 0;
    for (const [p, d] of Object.entries(data.files)) {
      const path = joinPath(root, p.endsWith('.json') ? p : p + '.json');
      await backend.write(path, serialize(sanitize(d?.elements)));
      first ||= path; count++;
    }
    await refreshTree();
    if (first) await openFile(first);
    toast(`Restored ${count} drawing${count === 1 ? '' : 's'} into “${root}”`);
    return;
  }
  if (Array.isArray(data?.elements)) {
    const name = data.name || filename.replace(/\.json$/i, '').replace(/\.(inkboard|excalidraw)$/i, '') || 'Imported';
    await newFile(targetFolder(), name, sanitize(data.elements));
    fitToContent(state.elements);
    toast(`Opened “${name}”`);
    return;
  }
  toast('Unrecognized file — expected an Inkboard drawing or backup');
}
$('#fileInput').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (file) guard(importText(await file.text(), file.name));
});
$('#stage').addEventListener('dragover', ev => { if (ev.dataTransfer.types.includes('Files')) ev.preventDefault(); });
$('#stage').addEventListener('drop', async ev => {
  const file = ev.dataTransfer.files[0];
  if (!file) return;
  ev.preventDefault();
  guard(importText(await file.text(), file.name));
});

// ───────────────────────── outline & status (review aids) ─────────────────────────
let outlineDirty = true;
function markOutline() { outlineDirty = true; requestRender(); }
const todoSummary = e => `${e.title} (${e.items.filter(i => i.done).length}/${e.items.length} done)`;
function snippet(e) {
  const t = e.type === 'text' ? e.text : e.type === 'todo' ? todoSummary(e) : e.label;
  if (t) return t.replace(/\s+/g, ' ').slice(0, 48);
  if (LINEAR.has(e.type) && (e.start || e.end)) return `${e.start || '·'} → ${e.end || '·'}`;
  return '';
}
function renderOutline() {
  outlineDirty = false;
  const panel = $('#outline');
  if (panel.classList.contains('hidden')) return;
  const els = [...state.elements].reverse();
  $('#outlineCount').textContent = els.length;
  $('#outlineList').innerHTML = els.length
    ? els.map(e => `<button class="ol-row${state.selected.has(e.id) ? ' sel' : ''}" data-oid="${esc(e.id)}" title="${esc(e.type)} ${esc(e.id)}">
        <span class="ol-ico">${TYPE_ICON[e.type] || '?'}</span>
        <span class="ol-id">${esc(e.id)}</span>
        <span class="ol-txt">${esc(snippet(e))}</span>
        ${e.by === 'agent' ? '<span class="badge" title="Added by an AI agent">AI</span>' : ''}
      </button>`).join('')
    : '<div class="empty">Empty canvas</div>';
}
$('#outlineList').addEventListener('click', ev => {
  const b = ev.target.closest('[data-oid]');
  const e = b && findEl(b.dataset.oid);
  if (!e) return;
  setTool('select');
  state.selected = ev.shiftKey ? new Set([...state.selected, e.id]) : new Set([e.id]);
  centerOn(e);
  syncProps();
});
$('#outlineList').addEventListener('dblclick', ev => {
  const e = findEl(ev.target.closest('[data-oid]')?.dataset.oid);
  if (e && e.type !== 'freedraw') startEdit(e);
});
function describe(e) {
  const b = bounds(e);
  const t = e.type === 'text' ? e.text : e.type === 'todo' ? todoSummary(e) : e.label;
  const link = LINEAR.has(e.type) && (e.start || e.end) ? ` ${e.start || '·'}→${e.end || '·'}` : '';
  return `${e.id} ${e.type} at (${round(b.x)}, ${round(b.y)}) ${round(b.w)}×${round(b.h)}${link}${t ? ` “${t.replace(/\n/g, ' ').slice(0, 60)}”` : ''}`;
}
function updateStatusSel(sel) {
  $('#statusSel').textContent = sel.length === 1 ? describe(sel[0]) : sel.length ? `${sel.length} selected` : '';
}

// ───────────────────────── agent API ─────────────────────────
function addSpecs(specs, by = 'agent') {
  const taken = new Set(state.elements.map(e => e.id));
  const created = [];
  try {
    for (const spec of specs) {
      const e = fromSpec(spec, taken, true, by);
      if (!e) throw new Error(`Can’t create ${JSON.stringify(spec)?.slice(0, 80)} — check "type" (and text for text elements)`);
      state.elements.push(e);
      created.push(e);
      if (!LINEAR.has(e.type)) lastPlaced = e;
    }
  } finally {
    if (created.length) { commit(); ensureVisible(created); requestRender(); }
  }
  return created;
}
// Agents should always see what they just drew: pan/zoom out if new elements are off-screen.
function ensureVisible(els) {
  syncBindings();
  const b = unionBounds(els), z = state.cam.zoom, m = 40;
  const vb = { x: state.cam.x + m / z, y: state.cam.y + m / z, w: (view.w - 2 * m) / z, h: (view.h - 2 * m) / z };
  if (b.x >= vb.x && b.y >= vb.y && b.x + b.w <= vb.x + vb.w && b.y + b.h <= vb.y + vb.h) return;
  fitToContent(state.elements);
}
function requireEl(id) {
  const e = findEl(String(id));
  if (!e) throw new Error(`No element with id “${id}”. Use list to see ids.`);
  return e;
}
function updateEl(id, patch = {}) {
  const e = requireEl(id);
  const before = { x: e.x, y: e.y };
  applyProps(e, patch);
  if (LINEAR.has(e.type) && (e.x !== before.x || e.y !== before.y)) detachArrows([e]);
  commit(); syncProps(); requestRender();
  return e;
}
function removeIds(ids) {
  const set = new Set(ids.map(String));
  for (const id of set) requireEl(id);
  removeElements(set);
  commit(); syncProps(); requestRender();
  return [...set];
}
const summary = e => {
  const b = bounds(e);
  const o = { id: e.id, type: e.type, x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) };
  if (e.type === 'text') o.text = e.text; else if (e.label) o.label = e.label;
  if (e.type === 'todo') { o.title = e.title; o.items = e.items.map(i => ({ ...i })); }
  if (LINEAR.has(e.type)) { if (e.start) o.from = e.start; if (e.end) o.to = e.end; }
  if (e.by) o.by = e.by;
  return o;
};
const filesAPI = {
  list: () => [...entries.values()].map(x => ({ path: x.path, type: x.type, name: displayName(x) })),
  current: () => current,
  async open(path) {
    const p = resolvePath(path);
    if (!p) throw new Error(`No drawing “${path}”. Use files to list them.`);
    await openFile(p);
    return p;
  },
  create: (name = 'Untitled', folder = '') => newFile(String(folder || '').replace(/^\/+|\/+$/g, ''), name),
  async mkdir(path) {
    path = String(path).split('/').map(cleanName).filter(Boolean).join('/');
    if (!path) throw new Error('Folder name required');
    await backend.mkdir(path);
    await refreshTree();
    return path;
  },
  async rename(path, name) {
    const p = resolvePath(path) || resolvePath(path, 'folder');
    if (!p) throw new Error(`Not found: ${path}`);
    return renamePath(p, name);
  },
  async move(path, folder = '') {
    const p = resolvePath(path) || resolvePath(path, 'folder');
    if (!p) throw new Error(`Not found: ${path}`);
    folder = String(folder).replace(/^\/+|\/+$/g, '');
    if (folder && entries.get(folder)?.type !== 'folder') await filesAPI.mkdir(folder);
    return moveInto(p, folder);
  },
  async remove(path) {
    const p = resolvePath(path) || resolvePath(path, 'folder');
    if (!p) throw new Error(`Not found: ${path}`);
    await deletePath(p, false);
    return p;
  },
};
const API_HELP = `window.board — drive Inkboard from JavaScript
  board.add({type:'rect', x, y, w, h, label, fill:'blue'})   → summary (pass an array to add many)
  board.add({type:'note', text:'…'})   board.add({type:'text', text:'Title', size:40})
  board.connect('a', 'b', {label:'yes'})        arrow that stays attached to both shapes
  board.update(id, {label:'New', x: 100})        board.remove(id, …)    board.clear()
  board.list()  board.get(id)  board.select([ids])  board.fit()  board.undo()  board.redo()
  await board.run('rect "A"\\nrect "B"\\nconnect rect-1 rect-2')   run command-bar script → [{ok, text}]
  board.files.list() .open(path) .create(name, folder) .mkdir(path) .rename(path, name) .move(path, folder) .remove(path)
  board.export.png() → data URL   board.export.svg() → string   board.export.json() → string
  board.shareUrl() → link that opens this board for anyone, with live updates
  board.add({type:'todo', title:'Launch', items:['Write docs', {text:'Ship', done:true}]})   board.check(id, 1)
  board.setName('Claude (agent)')   name shown on your live cursor
Placement: omit x/y to place right of the last added shape, or use rightOf / below / leftOf / above: id (+ gap).
Types: rect, ellipse, diamond, note, text, arrow, line, freedraw (points).`;

const api = {
  version: 2,
  help: () => API_HELP,
  list: () => state.elements.map(summary),
  get: id => { const e = findEl(String(id)); return e ? structuredClone(e) : null; },
  add(spec) {
    const out = addSpecs(Array.isArray(spec) ? spec : [spec]).map(summary);
    return Array.isArray(spec) ? out : out[0];
  },
  update: (id, patch) => summary(updateEl(id, patch)),
  remove: (...ids) => removeIds(ids.flat()),
  connect(from, to, opts = {}) {
    requireEl(from); requireEl(to);
    return api.add({ type: 'arrow', ...opts, from, to });
  },
  clear() { state.elements = []; state.selected.clear(); lastPlaced = null; commit(); syncProps(); requestRender(); },
  select(ids = []) {
    setTool('select');
    state.selected = new Set([].concat(ids).map(String).filter(id => findEl(id)));
    syncProps(); requestRender();
    return [...state.selected];
  },
  fit: () => fitToContent(state.elements),
  zoom: z => zoomAt(+z),
  center: id => centerOn(requireEl(id)),
  undo, redo,
  run: script => runScript(script),
  files: filesAPI,
  export: {
    png: () => (state.elements.length ? pngCanvas(state.elements).toDataURL('image/png') : null),
    svg: () => (state.elements.length ? svgString(state.elements) : null),
    json: () => serialize(state.elements),
  },
  shareUrl: () => shareUrl(),
  setName: name => setMyName(name),
  check(id, n, done = true) {
    const e = requireEl(id);
    if (e.type !== 'todo') throw new Error(`${id} is not a to-do list`);
    toggleTodo(e, n - 1, done);
    commit(); syncProps(); requestRender();
    return summary(e);
  },
  peers: () => [...peers.values()].map(({ name, file }) => ({ name, file })),
  get storage() { return backend.space ? 'shared' : backend.kind; },
};
window.board = window.inkboard = api;

// ───────────────────────── command language ─────────────────────────
const COMMAND_HELP = `SHAPES     rect | ellipse | diamond | note   [x y [w h]]  "label"  [key=value …]
TEXT       text [x y] "words"  [size=40]
CONNECT    connect ID ID [ID …] ["label"]     arrow ID ID ["label"]     (stays attached)
LINES      arrow x1 y1 x2 y2 [x3 y3 …] ["label"]     line x1 y1 x2 y2 …
PLACE      leave out x y → goes right of the last shape;  or right-of=ID  below=ID  left-of=ID  above=ID  gap=80
EDIT       set ID key=value …    move ID dx dy    moveto ID x y    delete ID … | delete all
VIEW       list    get ID    select ID … | all | none    zoom fit | in | out | 150    center ID
HISTORY    undo    redo
FILES      files    open PATH    new "Name" [in Folder]    folder "Path"
           rename PATH "New name"    move-file PATH Folder    delete-file PATH
TODO       todo [x y [w]] "Title" "task" "task" …    check ID 1 2    uncheck ID 1    add-item ID "task"
SHARE      share     → link to this board; everyone with it sees changes live
EXPORT     export png | svg | json
KEYS       id=my-id  fill=blue  stroke=red  fillStyle=solid|hachure|cross-hatch  strokeWidth=1|2|4
           strokeStyle=solid|dashed|dotted  roughness=0|1|2  opacity=0-100  size=20  font=hand|sketch|clean|code  label="…"
COLORS     black gray red green blue orange purple pink yellow teal white, or #hex
One command per line (or separate with ;). Quote text with "…"; use \\n for a line break.`;

function tokenize(line) {
  const re = /([A-Za-z][\w-]*)=("(?:[^"\\]|\\.)*"|'[^']*'|\S+)|"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  const unesc = s => s.replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
  const unq = v => (v[0] === '"' ? unesc(v.slice(1, -1)) : v[0] === "'" ? v.slice(1, -1) : v);
  const pos = [], opts = {};
  for (const m of line.matchAll(re)) {
    if (m[1]) opts[m[1]] = unq(m[2]);
    else if (m[3] !== undefined) pos.push({ s: unesc(m[3]), q: true });
    else if (m[4] !== undefined) pos.push({ s: m[4], q: true });
    else pos.push({ s: m[5], q: false });
  }
  return { pos, opts };
}
function splitStatements(line) {
  const out = [];
  let cur = '', quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { cur += ch; if (ch === '\\') cur += line[++i] ?? ''; else if (ch === quote) quote = null; }
    else if (ch === '"' || ch === "'") { quote = ch; cur += ch; }
    else if (ch === ';') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}
async function runScript(script) {
  const out = [];
  for (const raw of String(script).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    for (const stmt of splitStatements(line)) {
      try {
        const r = await runCommand(stmt);
        if (r) out.push({ ok: true, text: r });
      } catch (err) {
        out.push({ ok: false, text: `${stmt.split(/\s+/)[0]}: ${err.message}` });
      }
    }
  }
  return out;
}
async function runCommand(stmt) {
  const { pos, opts } = tokenize(stmt);
  const head = pos.shift();
  if (!head) return '';
  const cmd = head.s.toLowerCase();
  const nums = pos.filter(t => !t.q && isNum(t.s)).map(t => +t.s);
  const quoted = pos.filter(t => t.q).map(t => t.s);
  const words = pos.filter(t => !t.q && !isNum(t.s) && t.s !== '->' && t.s !== '→').map(t => t.s);
  const type = normType(cmd);

  if (type === 'todo') {
    const spec = { type, ...opts };
    if (nums.length >= 2) { spec.x = nums[0]; spec.y = nums[1]; }
    if (nums.length >= 3) spec.w = nums[2];
    const strs = [...quoted, ...words];
    if (strs.length) { spec.title = strs[0]; spec.items = strs.slice(1); }
    const [e] = addSpecs([spec]);
    return `+ ${describe(e)}`;
  }
  if (BOX.has(type) || type === 'text') {
    const spec = { type, ...opts };
    if (nums.length >= 2) { spec.x = nums[0]; spec.y = nums[1]; }
    if (nums.length >= 4 && BOX.has(type)) { spec.w = nums[2]; spec.h = nums[3]; }
    const content = [...quoted, ...words].join(' ');
    if (content) spec[type === 'text' ? 'text' : 'label'] = content;
    if (type === 'text' && !spec.text) throw new Error('needs text, e.g. text "Hello"');
    const [e] = addSpecs([spec]);
    return `+ ${describe(e)}`;
  }
  if (LINEAR.has(type) || cmd === 'connect') {
    const spec = { type: cmd === 'connect' ? 'arrow' : type, ...opts };
    if (quoted.length) spec.label = quoted.join(' ');
    const unknown = words.filter(w => !findEl(w));
    if (unknown.length) throw new Error(`unknown id${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);
    if (words.length >= 2) {
      const created = addSpecs(words.slice(1).map((to, i) => ({ ...spec, from: words[i], to })));
      return created.map(e => `+ ${describe(e)}`).join('\n');
    }
    if (cmd === 'connect') throw new Error('needs two element ids, e.g. connect rect-1 rect-2');
    if (nums.length >= 4 && nums.length % 2 === 0) {
      spec.x = nums[0]; spec.y = nums[1];
      spec.points = [];
      for (let i = 0; i < nums.length; i += 2) spec.points.push([nums[i] - nums[0], nums[i + 1] - nums[1]]);
      const [e] = addSpecs([spec]);
      return `+ ${describe(e)}`;
    }
    throw new Error(`use ${cmd} ID ID, or ${cmd} x1 y1 x2 y2`);
  }

  switch (cmd) {
    case 'help': case '?': return COMMAND_HELP;
    case 'check': case 'uncheck': case 'toggle': {
      const e = requireEl(words[0]);
      if (e.type !== 'todo' || !nums.length) throw new Error(`usage: ${cmd} TODO-ID 1 [2 …]  (item numbers start at 1)`);
      for (const n of nums) toggleTodo(e, n - 1, cmd === 'toggle' ? undefined : cmd === 'check');
      commit(); syncProps(); requestRender();
      return `~ ${describe(e)}`;
    }
    case 'add-item': case 'additem': {
      const e = requireEl(words[0]);
      if (e.type !== 'todo' || !quoted.length) throw new Error('usage: add-item TODO-ID "task" ["task" …]');
      e.items.push(...quoted.map(t => ({ text: t, done: false })));
      fitTodo(e); e.version++;
      commit(); syncProps(); requestRender();
      return `~ ${describe(e)}`;
    }
    case 'name': case 'iam': return `you are now “${setMyName([...quoted, ...words].join(' '))}”`;
    case 'share': case 'link': return backend === LocalBackend
      ? 'This board only lives in this browser, so there is no share link. Use the hosted site or node server.js.'
      : `Share link (anyone with it sees this space live): ${shareUrl()}`;
    case 'set': case 'update': case 'edit': {
      if (!words.length) throw new Error('usage: set ID key=value …');
      const patch = { ...opts };
      if (quoted.length) patch[findEl(words[0])?.type === 'text' ? 'text' : 'label'] = quoted.join(' ');
      return words.map(id => `~ ${describe(updateEl(id, patch))}`).join('\n');
    }
    case 'move': {
      if (!words.length || nums.length < 2) throw new Error('usage: move ID … dx dy');
      const els = words.map(requireEl);
      detachArrows(els);
      for (const e of els) { e.x += nums[0]; e.y += nums[1]; }
      commit(); syncProps(); requestRender();
      return els.map(e => `~ ${describe(e)}`).join('\n');
    }
    case 'moveto': case 'place': {
      if (words.length !== 1 || nums.length < 2) throw new Error('usage: moveto ID x y');
      const e = requireEl(words[0]), b = bounds(e);
      if (LINEAR.has(e.type)) detachArrows([e]);
      e.x += nums[0] - b.x; e.y += nums[1] - b.y;
      commit(); syncProps(); requestRender();
      return `~ ${describe(e)}`;
    }
    case 'delete': case 'remove': case 'del': {
      if (words[0] === 'all') { const n = state.elements.length; api.clear(); return `- cleared ${n} elements`; }
      if (!words.length) throw new Error('usage: delete ID …');
      return `- ${removeIds(words).join(', ')}`;
    }
    case 'clear': { const n = state.elements.length; api.clear(); return `- cleared ${n} elements`; }
    case 'list': case 'ls': case 'elements':
      return state.elements.length ? state.elements.map(describe).join('\n') : '(canvas is empty)';
    case 'get': case 'inspect': case 'show':
      return words.map(id => JSON.stringify(summary(requireEl(id)))).join('\n');
    case 'select': {
      if (words[0] === 'all') { selectAll(); return `selected ${state.selected.size}`; }
      if (words[0] === 'none') { api.select([]); return 'selection cleared'; }
      words.forEach(requireEl);
      api.select(words);
      return `selected ${words.join(', ')}`;
    }
    case 'undo': undo(); return 'undone';
    case 'redo': redo(); return 'redone';
    case 'fit': fitToContent(state.elements); return 'zoomed to fit';
    case 'zoom': {
      const a = words[0] || (nums.length ? String(nums[0]) : 'fit');
      if (a === 'fit') fitToContent(state.elements);
      else if (a === 'in') zoomStep(1);
      else if (a === 'out') zoomStep(-1);
      else if (isNum(a)) zoomAt(+a > 5 ? +a / 100 : +a);
      else throw new Error('usage: zoom fit | in | out | 150');
      return `zoom ${Math.round(state.cam.zoom * 100)}%`;
    }
    case 'center': case 'goto': {
      if (words.length) { centerOn(requireEl(words[0])); return `centered on ${words[0]}`; }
      if (nums.length >= 2) {
        state.cam.x = nums[0] - view.w / 2 / state.cam.zoom;
        state.cam.y = nums[1] - view.h / 2 / state.cam.zoom;
        afterCameraChange();
        return `centered on (${nums[0]}, ${nums[1]})`;
      }
      throw new Error('usage: center ID | center x y');
    }
    case 'files': case 'tree': {
      const lines = [];
      const walk = (dir, depth) => childrenOf(dir).forEach(x => {
        lines.push(`${'  '.repeat(depth)}${x.type === 'folder' ? displayName(x) + '/' : displayName(x)}${x.path === current ? '   ← open' : ''}`);
        if (x.type === 'folder') walk(x.path, depth + 1);
      });
      walk('', 0);
      return lines.join('\n') || '(no drawings)';
    }
    case 'open':
      return `opened ${await filesAPI.open(pos.map(t => t.s).join(' '))}`;
    case 'new': case 'new-file': {
      const all = pos.map(t => t.s);
      const inIdx = all.findIndex((s, i) => s === 'in' && !pos[i].q);
      const name = (inIdx >= 0 ? all.slice(0, inIdx) : all).join(' ') || 'Untitled';
      const folder = opts.in || opts.folder || (inIdx >= 0 ? all.slice(inIdx + 1).join(' ') : targetFolder());
      return `created and opened ${await filesAPI.create(name, folder)}`;
    }
    case 'folder': case 'mkdir': case 'new-folder':
      return `created folder ${await filesAPI.mkdir(pos.map(t => t.s).join(' '))}`;
    case 'rename': {
      const args = pos.map(t => t.s);
      if (args.length < 2) throw new Error('usage: rename PATH "New name"');
      return `renamed to ${await filesAPI.rename(args[0], args.slice(1).join(' '))}`;
    }
    case 'move-file': case 'mv': {
      const args = pos.map(t => t.s);
      if (!args.length) throw new Error('usage: move-file PATH Folder');
      return `moved to ${await filesAPI.move(args[0], args.slice(1).join(' '))}`;
    }
    case 'delete-file': case 'rm':
      return `deleted ${await filesAPI.remove(pos.map(t => t.s).join(' '))}`;
    case 'export': {
      const f = (words[0] || 'png').toLowerCase();
      if (f === 'png') exportPNG(); else if (f === 'svg') exportSVG(); else if (f === 'json') saveJSON();
      else throw new Error('usage: export png | svg | json');
      return `exported ${currentName()}.${f}`;
    }
    case 'style': {
      const tmp = { ...state.style, type: 'rectangle', version: 0 };
      applyProps(tmp, opts);
      for (const k of Object.keys(DEFAULT_STYLE)) state.style[k] = tmp[k];
      savePrefs(); syncProps();
      return `default style: ${JSON.stringify(state.style)}`;
    }
    case 'tool': setTool(normType(words[0])); return `tool: ${state.tool}`;
    case 'grid': state.grid = words[0] ? words[0] === 'on' : !state.grid; savePrefs(); requestRender(); return `grid ${state.grid ? 'on' : 'off'}`;
  }
  throw new Error('unknown command — type help');
}

// Command bar UI
const cmdHistory = readJSON('inkboard.cmdHistory', []);
let cmdHistIdx = -1;
function logLines(lines) {
  cmdLog.classList.remove('hidden');
  for (const { ok, text } of lines) {
    const div = document.createElement('div');
    div.className = ok ? 'ok' : 'err';
    div.textContent = text;
    cmdLog.appendChild(div);
  }
  while (cmdLog.children.length > 80) cmdLog.firstChild.remove();
  cmdLog.scrollTop = cmdLog.scrollHeight;
  scheduleLogHide();
}
// The log stays while you work in the command bar and tucks away shortly after.
let logTimer = null;
function scheduleLogHide() {
  clearTimeout(logTimer);
  logTimer = setTimeout(() => {
    if (document.activeElement === cmdInput || cmdLog.matches(':hover')) return scheduleLogHide();
    cmdLog.classList.add('hidden');
  }, 6000);
}
cmdInput.addEventListener('focus', () => { if (cmdLog.children.length) { cmdLog.classList.remove('hidden'); scheduleLogHide(); } });
function openCommandBar() {
  $('#cmdbar').classList.remove('collapsed');
  cmdInput.focus(); // synchronous, so fast typists and agents never lose keystrokes
}
function closeCommandBar() {
  $('#cmdbar').classList.add('collapsed');
  cmdLog.classList.add('hidden');
  cmdInput.blur();
}
cmdInput.addEventListener('blur', () => { setTimeout(() => { if (!cmdInput.value.trim() && document.activeElement !== cmdInput && !$('#cmdbar').matches(':hover')) closeCommandBar(); }, 150); });
async function submitCommand() {
  const script = cmdInput.value.trim();
  if (!script) return;
  cmdInput.value = '';
  autoGrow();
  cmdHistory.push(script);
  if (cmdHistory.length > 100) cmdHistory.shift();
  cmdHistIdx = -1;
  try { localStorage.setItem('inkboard.cmdHistory', JSON.stringify(cmdHistory)); } catch { /* ignore */ }
  logLines([{ ok: true, text: '› ' + script.replace(/\n/g, '\n  '), cls: 'echo' }]);
  cmdLog.lastChild.classList.add('echo');
  const out = await runScript(script);
  logLines(out.length ? out : [{ ok: true, text: 'ok' }]);
}
function autoGrow() {
  cmdInput.style.height = 'auto';
  cmdInput.style.height = Math.min(cmdInput.scrollHeight, 160) + 'px';
}
cmdInput.addEventListener('input', autoGrow);
cmdInput.addEventListener('keydown', ev => {
  ev.stopPropagation();
  if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); submitCommand(); return; }
  if (ev.key === 'Escape') { closeCommandBar(); return; }
  const single = !cmdInput.value.includes('\n');
  if (ev.key === 'ArrowUp' && single && cmdHistory.length) {
    ev.preventDefault();
    cmdHistIdx = cmdHistIdx < 0 ? cmdHistory.length - 1 : Math.max(0, cmdHistIdx - 1);
    cmdInput.value = cmdHistory[cmdHistIdx];
    autoGrow();
  } else if (ev.key === 'ArrowDown' && single && cmdHistIdx >= 0) {
    ev.preventDefault();
    cmdHistIdx++;
    if (cmdHistIdx >= cmdHistory.length) { cmdHistIdx = -1; cmdInput.value = ''; }
    else cmdInput.value = cmdHistory[cmdHistIdx];
    autoGrow();
  }
});

// ───────────────────────── commands, menus, keyboard ─────────────────────────
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}
const closeMenu = () => $('#menu').classList.add('hidden');
function toggleOutline() {
  const panel = $('#outline');
  panel.classList.toggle('hidden');
  $('#outlineBtn').classList.toggle('active', !panel.classList.contains('hidden'));
  savePrefs();
  markOutline();
}

const COMMANDS = {
  'new-file': () => guard(newFile().then(focusTitle)),
  'new-folder': () => guard(newFolder().then(startRename)),
  'open': () => $('#fileInput').click(),
  'save-json': saveJSON,
  'export-png': exportPNG,
  'export-svg': exportSVG,
  'backup': () => guard(backupAll()),
  'toggle-sidebar': () => { document.body.classList.toggle('sidebar-closed'); savePrefs(); },
  'outline': toggleOutline,
  'menu': () => $('#menu').classList.toggle('hidden'),
  'undo': undo,
  'redo': redo,
  'lock': toggleLock,
  'grid': () => { state.grid = !state.grid; savePrefs(); requestRender(); },
  'theme': () => { document.body.classList.toggle('dark'); savePrefs(); },
  'help': () => $('#help').classList.remove('hidden'),
  'close-help': () => $('#help').classList.add('hidden'),
  'run': submitCommand,
  'share': copyShareLink,
  'open-cmd': openCommandBar,
  'close-cmd': closeCommandBar,
  'rename-me': openNamePopover,
  'clear-log': () => { cmdLog.innerHTML = ''; closeCommandBar(); },
  'clear': () => {
    if (!state.elements.length || !confirm('Clear everything on this canvas? You can undo this.')) return;
    api.clear();
  },
  'zoom-in': () => zoomStep(1),
  'zoom-out': () => zoomStep(-1),
  'zoom-reset': () => zoomAt(1),
  'fit': () => fitToContent(),
  'duplicate': () => duplicateSelection(),
  'delete': deleteSelected,
  'to-back': () => reorder('to-back'),
  'backward': () => reorder('backward'),
  'forward': () => reorder('forward'),
  'to-front': () => reorder('to-front'),
};
document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-cmd]');
  if (b) {
    const cmd = b.dataset.cmd;
    if (cmd !== 'menu' && b.closest('#menu')) closeMenu();
    COMMANDS[cmd]?.();
    return;
  }
  const tb = ev.target.closest('[data-tool]');
  if (tb) { setTool(tb.dataset.tool); return; }
  if (!ev.target.closest('.menu-wrap')) closeMenu();
});
$('#help').addEventListener('click', ev => { if (ev.target.id === 'help') COMMANDS['close-help'](); });

window.addEventListener('keydown', ev => {
  if (isTyping(ev.target)) return;
  const mod = ev.metaKey || ev.ctrlKey;
  const k = ev.key.toLowerCase();
  if (ev.key === ' ') {
    ev.preventDefault();
    if (!spaceDown) { spaceDown = true; updateCursor(); }
    return;
  }
  if (mod) {
    const map = {
      z: () => (ev.shiftKey ? redo() : undo()), y: redo, d: () => duplicateSelection(), a: selectAll,
      s: () => { saveCurrent(); toast(backend.kind === 'disk' ? 'Saved to disk' : 'Saved in this browser'); }, o: COMMANDS.open,
      k: openCommandBar,
      '\\': COMMANDS['toggle-sidebar'],
      '=': () => zoomStep(1), '+': () => zoomStep(1), '-': () => zoomStep(-1), '0': () => zoomAt(1),
      ']': () => reorder(ev.shiftKey ? 'to-front' : 'forward'), '}': () => reorder('to-front'),
      '[': () => reorder(ev.shiftKey ? 'to-back' : 'backward'), '{': () => reorder('to-back'),
    };
    if (map[k]) { ev.preventDefault(); map[k](); }
    return;
  }
  if (!$('#help').classList.contains('hidden') && ev.key === 'Escape') { COMMANDS['close-help'](); return; }
  if (ev.key === '/') { ev.preventDefault(); openCommandBar(); return; }
  if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); deleteSelected(); return; }
  if (ev.key === 'Escape') { state.selected.clear(); closeMenu(); setTool('select'); return; }
  if (ev.key === 'Enter' && state.selected.size === 1) {
    const e = selectedEls()[0];
    if (e.type !== 'freedraw') { ev.preventDefault(); startEdit(e); }
    return;
  }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[ev.key] && state.selected.size) {
    ev.preventDefault();
    const m = ev.shiftKey ? 10 : 1;
    nudge(arrows[ev.key][0] * m, arrows[ev.key][1] * m);
    return;
  }
  if (ev.shiftKey && ev.code === 'Digit1') { fitToContent(); return; }
  if (ev.key === '?') { COMMANDS.help(); return; }
  if (ev.altKey || ev.shiftKey) return;
  if (k === 'q') { toggleLock(); return; }
  if (k === 'g') { COMMANDS.grid(); return; }
  if (TOOL_KEYS[k]) setTool(TOOL_KEYS[k]);
});
window.addEventListener('keyup', ev => { if (ev.key === ' ') { spaceDown = false; updateCursor(); } });
window.addEventListener('blur', () => { spaceDown = false; });
window.addEventListener('beforeunload', () => { if (editing) commitText(); saveCurrent(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveCurrent(); else poll(); });

// ───────────────────────── welcome drawing ─────────────────────────
function welcomeScene() {
  const taken = new Set();
  const specs = [
    { type: 'text', id: 'title', x: 0, y: 0, text: 'Welcome to Inkboard ✎', size: 48 },
    { type: 'text', id: 'subtitle', x: 2, y: 72, text: 'A live whiteboard for people and AI agents. Share the link and draw together.', size: 22, stroke: '#868e96' },
    { type: 'rect', id: 'agent', x: 0, y: 160, w: 200, h: 96, label: 'Agent drafts' },
    { type: 'diamond', id: 'review', x: 330, y: 143, w: 220, h: 130, label: 'Team reviews' },
    { type: 'ellipse', id: 'ship', x: 690, y: 158, w: 200, h: 100, label: 'Ship it' },
    { type: 'arrow', id: 'a1', from: 'agent', to: 'review', label: 'share' },
    { type: 'arrow', id: 'a2', from: 'review', to: 'ship', label: 'approve' },
    { type: 'todo', id: 'start-here', x: 0, y: 330, w: 420, title: 'Start here',
      items: [{ text: 'Press Share and send the link', done: false }, { text: 'Draw with keys 1–9 (C for to-do lists)', done: false },
        { text: 'Double-click any shape to label it', done: false }, { text: 'Click a box to tick it', done: true }] },
    { type: 'note', id: 'for-agents', x: 470, y: 330, w: 420, h: 190, size: 18,
      text: 'Agents: open the Command button (or press /) and type\nrect "Idea"\nconnect agent review\nhelp\nor use window.board. See AGENTS.md.' },
  ];
  return specs.map(s => fromSpec({ fillStyle: 'solid', ...s }, taken, true)).filter(Boolean);
}

// First visit to the hosted site: bring drawings made earlier in this browser into the new space.
async function importBrowserDrawings() {
  let list = [];
  try { list = (await LocalBackend.list()).filter(x => x.type === 'file'); } catch { return; }
  if (!list.length) return;
  for (const en of list) {
    try {
      const { data } = await LocalBackend.read(en.path);
      await backend.write(joinPath('From this browser', en.path), serialize(sanitize(data?.elements)));
    } catch { /* skip unreadable */ }
  }
  await refreshTree();
  toast(`Copied ${list.length} drawing${list.length === 1 ? '' : 's'} from this browser into your shared space`);
}

// ───────────────────────── boot ─────────────────────────
(async function boot() {
  if (prefs.theme === 'dark' || (!prefs.theme && matchMedia('(prefers-color-scheme: dark)').matches)) document.body.classList.add('dark');
  if (prefs.sidebar === false || (prefs.sidebar === undefined && innerWidth < 760)) document.body.classList.add('sidebar-closed');
  if (prefs.outline) { $('#outline').classList.remove('hidden'); $('#outlineBtn').classList.add('active'); }
  $$('button[title]:not([aria-label])').forEach(b => b.setAttribute('aria-label', b.title.split(' — ')[0]));
  $('#cmdHelp').textContent = COMMAND_HELP;
  $('#apiHelp').textContent = API_HELP;
  resize();
  backend = await detectBackend();
  await refreshTree();
  if (createdSpace) await importBrowserDrawings();
  if (![...entries.values()].some(x => x.type === 'file')) {
    await backend.write('Welcome.json', serialize(welcomeScene()));
    await refreshTree();
  }
  const want = new URLSearchParams(location.search).get('file') || localStorage.getItem('inkboard.current');
  const path = (want && resolvePath(want)) || null;
  if (path) await openFile(path); else await openFallback();
  setTool('select');
  connectLive();
  setInterval(() => { if (!wsLive || Date.now() - lastPoll > 15000) poll(); }, 1500);
  // Re-measure text once the handwriting font has loaded.
  Promise.all(['"Shantell Sans"', 'Kalam', 'Inter'].map(f => document.fonts?.load(`20px ${f}`))).then(() => {
    state.elements.forEach(e => { if (e.type === 'text') measureText(e); e.version++; });
    cache.clear();
    requestRender();
  }).catch(() => {});
})();
})();
