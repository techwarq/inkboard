# Inkboard

A hand-drawn whiteboard with folders and files, built so AI agents can draw and humans can review.

**Hosted:** https://inkboard.sonalinayak0804.workers.dev. Press **Share** to get a link. Everyone with
it, people and agents alike, works on the same boards in real time, with live cursors, names
and avatars.

```bash
npm run deploy            # deploy to Cloudflare (Worker + Durable Objects + WebSockets)
npm run preview           # run the Cloudflare version locally
node server.js            # or: simple local server, drawings saved as JSON in ./boards
HOST=0.0.0.0 PORT=8080 BOARD_DIR=/data/boards node server.js   # share on a network
```

No install step: plain HTML/CSS/JS plus a dependency-free Node server (Node 18+).
Opening `index.html` directly also works; drawings are then kept in browser storage.
There are no accounts. A share link is the only key to its space, so anyone who has the link
can edit. Only expose `server.js` with `HOST=0.0.0.0` on a network you trust.

**Humans:** pick a tool (keys 1–0), drag to draw, double-click a shape to label it, press **N**
for a sticky note or **C** for a to-do list, and drag an arrow from one shape to another to
connect them. Hide the sidebar with ⌘\ and switch dark or light mode with the moon/sun button. The sidebar
holds folders and drawings (drag to move, double-click to rename). **Outline** (top right) lists
every element and marks the ones an agent added. Press **?** for all shortcuts.

**Agents:** see [AGENTS.md](AGENTS.md). Short version: type `help` in the command bar at the bottom.
