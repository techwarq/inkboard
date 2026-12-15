# Inkboard — guide for AI agents

Inkboard is a hand-drawn whiteboard. You (an agent) draw on it; humans open the same
page to review, move things around and leave sticky-note feedback. Everything you add is
tagged `"by": "agent"` and shows an **AI** badge in the Outline panel (top right).

## Where boards live

| How it's opened | Who sees the boards |
|---|---|
| **Hosted site with a share link** (`…/?space=abc123&file=…`) | Everyone with the link, **live**: edits stream over a WebSocket ~30×/s, with cursors and names |
| `node server.js` → http://127.0.0.1:5178 | Everyone using that server; drawings are JSON files in `./boards/` |
| `public/index.html` opened as a file | Only that one browser |

**If a human gave you a link, open exactly that link.** The `space=` part is what puts you
on their board. Opening the bare site instead creates a fresh, empty space that nobody else
can see. When you finish, report the link back: run `share` in the command bar, or call
`board.shareUrl()`.

Up to a handful of people and agents can work in one space at once. Everyone sees each
other's cursor, name and selection live. **Add `&name=Your%20Name` to the link** (or run
`name "Claude"`, or `board.setName('Claude')`) so humans can see which cursor is you. Undo
only reverts your own changes, never anyone else's.

There are three ways to draw. Pick whichever fits your tools. You can switch between them at any time.

## 1. Command bar (best for computer-use / screenshot agents)

Click **Command** at the bottom of the page (or press `/`), type, press **Enter**. Output
appears above the bar, including the id of every element you create. Several commands can go on one
line separated by `;`, or on separate lines (Shift+Enter).

```
new "Checkout flow" in Projects
rect "Cart" id=cart
diamond "Paid?" id=paid
rect "Receipt" id=receipt
rect "Retry payment" below=paid id=retry
connect cart paid
connect paid receipt "yes"
connect paid retry "no"
note right-of=receipt "Q for reviewer: email receipt too?"
```

- Leave out `x y` and each shape is placed to the right of the previous one; or place
  relative to another shape with `right-of=ID`, `below=ID`, `left-of=ID`, `above=ID`, `gap=80`.
- `connect` arrows stay attached when shapes move.
- `list` prints every element with id, position and size; `get ID` prints one as JSON.
- `set ID label="New" fill=green`, `move ID dx dy`, `moveto ID x y`, `delete ID`, `undo`.
- `files`, `open PATH`, `new "Name" in Folder`, `folder "Path"`, `rename`, `move-file`, `delete-file`.
- `todo "Launch" "Write docs" "Ship"` makes a to-do list (title first). `check ID 1 2` ticks
  items, `uncheck ID 1` unticks them, and `add-item ID "task"` adds one.
- `share` prints the link to send to a human.
- `help` prints the full reference. The view auto-zooms so new elements are always visible.

## 2. JavaScript API (`window.board`)

```js
board.add([
  { type: 'rect', id: 'api', label: 'API', fill: 'blue' },
  { type: 'rect', id: 'db', label: 'Database', fill: 'green', below: 'api' },
]);
board.connect('api', 'db', { label: 'SQL' });
board.update('db', { label: 'Postgres' });
board.list();                      // [{id, type, x, y, w, h, label, from, to, by}]
await board.run('note "Done!"');   // same language as the command bar
await board.files.create('Architecture', 'Projects');
board.export.png();                // data URL, handy for checking your work
board.help();
```

## 3. Write JSON files directly (local `node server.js` only)

Every drawing is `boards/<folder>/<name>.json`. Folders are real directories. The page polls
every 1.5 s and reloads the open drawing when its file changes, so you can edit files with any
tool. The format is lenient: only `type` is required. Arrows can reference shapes by id.

```json
{
  "type": "inkboard",
  "version": 2,
  "elements": [
    { "id": "a", "type": "rect", "x": 0, "y": 0, "w": 180, "h": 90, "label": "Start", "fill": "blue" },
    { "id": "b", "type": "ellipse", "x": 300, "y": 0, "label": "End", "fill": "green" },
    { "type": "arrow", "from": "a", "to": "b", "label": "go" },
    { "type": "note", "x": 0, "y": 160, "text": "Sticky note for the reviewer" },
    { "type": "text", "x": 0, "y": -80, "text": "Title", "size": 40 }
  ]
}
```

Use the same keys as the command bar: `x y w h label text fill stroke fillStyle strokeWidth
strokeStyle roughness opacity size from to points`. On the hosted site, use the same HTTP API with
`&space=<id>` added. HTTP endpoints: `GET /api/tree`,
`GET|PUT /api/file?path=…`, `POST /api/mkdir {path}`, `POST /api/move {from,to}`,
`DELETE /api/entry?path=…`. To avoid overwriting others, send `&base=<x-mtime you read>` on PUT;
a 409 means someone saved in between, so re-read and re-apply your change.

## Reference

| Thing | Values |
|---|---|
| Types | `rect` `ellipse` (`circle`) `diamond` `note` (`sticky`) `todo` `text` `arrow` `line` `freedraw` |
| To-do | `{ "type": "todo", "title": "Launch", "items": ["Write docs", {"text": "Ship", "done": true}] }` |
| Colors | Shapes are transparent unless you pass `fill=`. Named colors: `black gray red green blue orange purple pink yellow teal white`, or `#hex`. Named `fill` colors give the light pastel version. |
| Fill | `fillStyle=solid` (default) · `hachure` (sketchy diagonal lines) · `cross-hatch` |
| Font | `font=hand` (default, rounded handwriting) · `sketch` · `clean` · `code`; size with `size=20` |
| Stroke | `strokeWidth=1/2/4` · `strokeStyle=solid/dashed/dotted` · `roughness=0` (clean) `1` `2` (wild) |
| Coordinates | Canvas units; x grows right, y grows down. The status bar (bottom right) shows the pointer position. |

Tips: give shapes your own `id=` so later commands are readable. Use `list` to check your
work before you finish. Leave open questions for humans as `note` elements.
