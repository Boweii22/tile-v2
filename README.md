# Tile (working title)

Push your screens together. They become one.

> Work in progress: milestone 2 of 6 (real screens). Swipe to join, the full home page, sound and the other worlds come next.

## Try it

```sh
pnpm install
pnpm dev        # starts the relay and the web app, and opens the simulator
```

**With real devices:** open the "Network" address Vite prints (like `http://192.168.0.154:5173`) on the first device and press **Join with this screen**. Scan the picture code with a second device, or open the same address there and type the short code. Devices must be on the same Wi-Fi. Allow Node.js through the firewall on private networks if asked. For screens that stay awake, use `pnpm dev:https` (see [docs/https.md](docs/https.md)).

Then use the screen-count pill at the top for: add a screen, **arrange screens** (drag the numbers to match your table), **match a bank card** (tells the screen its real size), full screen, and leave.

**On one computer:**

`pnpm dev` also opens the simulator, which puts a phone, a tablet turned on its side, and a laptop on one table. Each one runs the real networking code over a pretend network.

- Tap the water to feed the fish. Drag or flick a lily pad off one screen and it lands on the next.
- Drag a screen by its edge to move it; the pond stays put. Arrow keys move the selected screen and R turns it.
- Use the sliders to add delay, jitter and lost messages, and to set how far apart the screens' clocks start.
- Select a screen to turn it, put it to sleep, cut its network for 2 s, or remove it.
- The panel shows how closely the screens agree on where the fish is, in millimetres.

**Pour (a second world, not in a picker yet):** open `/?world=pour` to start a Pour room, or `/sim.html?world=pour` in the simulator. Tip a screen (or drag its water) and it pours into the screen beside it. See [docs/pour.md](docs/pour.md).

## Checks

```sh
pnpm typecheck  # TypeScript, strict
pnpm test       # unit and simulated-room tests (Vitest)
pnpm test:e2e   # Chromium (Playwright): the simulator, and up to four browsers in one room via the relay
```

Testing on phones and tablets: [docs/real-devices.md](docs/real-devices.md).

## Run your own

```sh
docker build -t tile .
docker run -p 8787:8787 tile      # open http://localhost:8787
```

Or without Docker: `pnpm start` (builds, then serves the app and relay on port 8787). Put HTTPS in front for phones (see [docs/https.md](docs/https.md)).

## Privacy

No accounts, no ads, no tracking, and nothing you do is stored. The relay passes messages between the screens in a room and keeps rooms only in memory; a room vanishes when its last screen leaves. The room's secret travels after `#` in the link, so it is never sent in a page request.

## Layout

```
apps/web          the web app and the simulator
apps/relay        the WebSocket relay (also serves the built app)
packages/core     protocol, clock, geometry, leader, snapshots, session. No DOM.
packages/sdk      what world authors import
worlds/pond       the koi pond
worlds/pour       Pour: tip one screen's water into the next
```

## Licence

MIT. Third-party assets are listed in [LICENSES.md](LICENSES.md).
