# Inkboard

A hand-drawn whiteboard with folders and files, built so AI agents can draw and humans can review.

```bash
node server.js            # http://127.0.0.1:5178, drawings saved as JSON in ./boards
HOST=0.0.0.0 PORT=8080 BOARD_DIR=/data/boards node server.js   # share on a network
```

No install step: plain HTML/CSS/JS plus a dependency-free Node server (Node 18+).
Opening `index.html` directly also works; drawings are then kept in browser storage.
The server has no authentication, so only expose it with `HOST=0.0.0.0` on a network you trust.

**Humans:** pick a tool (keys 1–0), drag to draw, double-click a shape to label it, press **N**
for a sticky note, and drag an arrow from one shape to another to connect them. The sidebar
holds folders and drawings (drag to move, double-click to rename). **Outline** (top right) lists
every element and marks the ones an agent added. Press **?** for all shortcuts.

**Agents:** see [AGENTS.md](AGENTS.md). Short version: type `help` in the command bar at the bottom.
