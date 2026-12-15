# Inkboard — guide for AI agents

Inkboard is a hand-drawn whiteboard. You (an agent) draw on it; humans open the same
page to review, move things around and leave sticky-note feedback. Everything you add is
tagged `"by": "agent"` and shows an **AI** badge in the Outline panel (top right).

Start it with `node server.js` → http://127.0.0.1:5178 (drawings live in `./boards/`).
Opening `index.html` without the server also works, but drawings then stay in that browser.

There are three ways to draw. Pick whichever fits your tools. You can switch between them at any time.

## 1. Command bar (best for computer-use / screenshot agents)

Click the bar at the bottom of the page (or press `/`), type, press **Enter**. Output appears
above the bar, including the id of every element you create. Several commands can go on one
line separated by `;`, or on separate lines (Shift+Enter).

```
new "Checkout flow" in Projects
rect "Cart" fill=blue id=cart
diamond "Paid?" fill=yellow id=paid
rect "Receipt" fill=green id=receipt
rect "Retry payment" fill=red below=paid id=retry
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

## 3. Write JSON files directly (when the server is running)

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
strokeStyle roughness opacity size from to points`. HTTP equivalents: `GET /api/tree`,
`GET|PUT /api/file?path=…`, `POST /api/mkdir {path}`, `POST /api/move {from,to}`,
`DELETE /api/entry?path=…`.

## Reference

| Thing | Values |
|---|---|
| Types | `rect` `ellipse` (`circle`) `diamond` `note` (`sticky`) `text` `arrow` `line` `freedraw` |
| Colors | `black gray red green blue orange purple pink yellow teal white` or `#hex`. Named `fill` colors give the light pastel version. |
| Fill | `fillStyle=solid` (default) · `hachure` (sketchy diagonal lines) · `cross-hatch` |
| Stroke | `strokeWidth=1/2/4` · `strokeStyle=solid/dashed/dotted` · `roughness=0` (clean) `1` `2` (wild) |
| Coordinates | Canvas units; x grows right, y grows down. The status bar (bottom right) shows the pointer position. |

Tips: give shapes your own `id=` so later commands are readable. Use `list` to check your
work before you finish. Leave open questions for humans as `note` elements.
