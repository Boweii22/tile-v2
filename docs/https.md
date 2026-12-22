# HTTPS at home

Tile works over plain `http://` on your home Wi-Fi, but browsers keep some features for secure (`https://`) pages:

| Feature | Plain http on Wi-Fi | https |
| --- | --- | --- |
| Joining, the pond, touch, arranging | Works | Works |
| Keeping the screen awake (Wake Lock) | Missing: the screen may sleep, and its neighbours carry on without it | Works |
| Motion sensors (tilt the pond, later) | Missing on iPhone and iPad | Works after a tap and a permission prompt |
| Sound | Works after a tap | Works after a tap |
| Full screen | Works on Android and desktop; iPhone never allows it for web pages | Same |

`localhost` counts as secure, so the computer running `pnpm dev` gets everything. Phones reaching it by Wi-Fi address do not.

## Option 1: a self-signed certificate (quickest)

```sh
pnpm dev:https
```

Open the `https://192.168.…:5173` address it prints, on each device. Each browser warns that the certificate is not trusted, because it was made on your computer a moment ago. Choose the option to continue anyway (on iPhone: "Show Details", then "visit this website"). Do this once per device.

## Option 2: a locally trusted certificate (no warnings)

Install [mkcert](https://github.com/FiloSottile/mkcert), then:

```sh
mkcert -install
mkcert 192.168.0.154 localhost      # your computer's Wi-Fi address
```

Phones need mkcert's root certificate installed and trusted as well (see mkcert's README, "Mobile devices"). This is more set-up, but no warnings afterwards. Point Vite at the two files with `server.https` in `apps/web/vite.config.ts`.

## Option 3: a real domain

The Docker image serves plain http on port 8787. Put any HTTPS reverse proxy in front (Caddy does certificates by itself):

```
tile.example.com {
  reverse_proxy localhost:8787
}
```

## Firewall

On Windows the first `pnpm dev` asks whether Node.js may accept connections. Allow it on **private** networks, or phones cannot reach your computer. Only the web port (5173) needs to be reachable; it passes room traffic to the relay inside your computer.
