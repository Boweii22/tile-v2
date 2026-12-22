/**
 * The relay: passes messages between the devices in a room, answers clock
 * pings, and hands out short codes. It stores nothing: rooms live in memory
 * and vanish when the last device leaves. It never reads what devices say to
 * each other beyond checking the envelope and its size.
 *
 * Written in erasable TypeScript so Node runs it directly (no build step).
 */
import { createHash, randomInt } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

export interface RelayOptions {
  port?: number;
  host?: string;
  /** Serve the built web app from here (production). */
  staticDir?: string;
  /** Devices per room. */
  maxRoom?: number;
  /** Short codes last this long, ms. */
  codeTtlMs?: number;
  /** Believe X-Forwarded-For (only behind a proxy you run). */
  trustProxy?: boolean;
  /** Wall clock for code expiry; tests replace it. */
  wallNow?: () => number;
  /** Write one line per notable event. Never logs room secrets or message contents. */
  log?: (line: string) => void;
}

export interface Relay {
  port: number;
  server: Server;
  /** Rooms currently open (for tests and health). */
  roomCount(): number;
  close(): Promise<void>;
}

/** Shared time starts here, so numbers stay small and survive a restart. */
const EPOCH = Date.UTC(2026, 0, 1);
const MAX_MESSAGE = 256 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{22,64}$/;
/** No 0/O, 1/I/L: easy to read aloud and type. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LEN = 6;

interface Bucket {
  tokens: number;
  last: number;
}
function allow(b: Bucket, now: number, rate: number, burst: number): boolean {
  b.tokens = Math.min(burst, b.tokens + ((now - b.last) / 1000) * rate);
  b.last = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

interface Client {
  ws: WebSocket;
  ip: string;
  id: string | null;
  room: Room | null;
  bucket: Bucket;
  alive: boolean;
}

interface Room {
  key: string;
  secret: string;
  clients: Map<string, Client>;
  code: { code: string; expires: number } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The room's key is a hash of its secret, so the secret is never used as a map key or logged. */
const roomKey = (secret: string) => createHash('sha256').update(secret).digest('hex');

export function sharedNow(): number {
  return performance.timeOrigin + performance.now() - EPOCH;
}

export function normaliseCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), screen-wake-lock=(self), fullscreen=(self), accelerometer=(self), gyroscope=(self)',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export function startRelay(o: RelayOptions = {}): Promise<Relay> {
  const maxRoom = o.maxRoom ?? 24;
  const codeTtl = o.codeTtlMs ?? 10 * 60_000;
  const wallNow = o.wallNow ?? Date.now;
  const log = o.log ?? (() => {});
  const rooms = new Map<string, Room>();
  const codes = new Map<string, Room>();
  const redeemBuckets = new Map<string, Bucket>();
  const perIp = new Map<string, number>();
  const clients = new Set<Client>();
  const staticRoot = o.staticDir ? resolve(o.staticDir) : null;

  // ---------- HTTP: health and the built app ----------

  function serveStatic(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
      return;
    }
    if (!staticRoot || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(staticRoot, path));
    if (file !== staticRoot && !file.startsWith(staticRoot + sep)) {
      res.writeHead(403).end();
      return;
    }
    let target = file;
    try {
      if (!statSync(target).isFile()) throw new Error('not a file');
    } catch {
      target = join(staticRoot, 'index.html'); // the app handles its own routes
    }
    const immutable = path.startsWith('/assets/');
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[extname(target)] ?? 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(target).pipe(res);
  }

  const server = createServer(serveStatic);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE + 1024 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const ip = clientIp(req);
    const n = perIp.get(ip) ?? 0;
    if (n >= 64) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, ip));
  });

  function clientIp(req: IncomingMessage): string {
    if (o.trustProxy) {
      const f = req.headers['x-forwarded-for'];
      const first = (Array.isArray(f) ? f[0] : f)?.split(',')[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? '?';
  }

  // ---------- rooms ----------

  function send(c: Client, msg: unknown): void {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg));
  }

  function announcePeers(room: Room): void {
    const ids = [...room.clients.keys()];
    for (const c of room.clients.values()) send(c, { t: 'peers', ids: ids.filter((i) => i !== c.id) });
  }

  function leaveRoom(c: Client): void {
    const room = c.room;
    if (!room || !c.id) return;
    if (room.clients.get(c.id) === c) {
      room.clients.delete(c.id);
      if (room.clients.size === 0) {
        rooms.delete(room.key);
        if (room.code) codes.delete(room.code.code);
        log('room closed');
      } else announcePeers(room);
    }
    c.room = null;
  }

  function joinRoom(c: Client, secret: string, id: string): void {
    if (c.room) leaveRoom(c);
    const key = roomKey(secret);
    let room = rooms.get(key);
    if (!room) {
      room = { key, secret, clients: new Map(), code: null };
      rooms.set(key, room);
      log('room opened');
    }
    const old = room.clients.get(id);
    if (!old && room.clients.size >= maxRoom) {
      send(c, { t: 'error', reason: 'full' });
      return;
    }
    if (old && old !== c) {
      // The same device reconnecting: the new connection takes its place.
      old.room = null;
      old.ws.close(4000, 'replaced');
    }
    c.id = id;
    c.room = room;
    room.clients.set(id, c);
    send(c, { t: 'welcome', id, max: maxRoom, ts: sharedNow() });
    announcePeers(room);
  }

  function makeCode(room: Room): { code: string; expiresIn: number } {
    const now = wallNow();
    // Reuse a code with plenty of life left, so every screen shows the same one.
    if (room.code && room.code.expires - now > 2 * 60_000) return { code: room.code.code, expiresIn: room.code.expires - now };
    if (room.code) codes.delete(room.code.code);
    let code = '';
    do {
      code = '';
      for (let i = 0; i < CODE_LEN; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    } while (codes.has(code));
    room.code = { code, expires: now + codeTtl };
    codes.set(code, room);
    return { code, expiresIn: codeTtl };
  }

  function redeem(c: Client, raw: string): void {
    let b = redeemBuckets.get(c.ip);
    if (!b) redeemBuckets.set(c.ip, (b = { tokens: 10, last: wallNow() }));
    // About ten tries a minute per address: guessing a code would take years.
    if (!allow(b, wallNow(), 10 / 60, 10)) {
      send(c, { t: 'error', reason: 'slow-down' });
      return;
    }
    const code = normaliseCode(raw);
    const room = codes.get(code);
    if (!room || !room.code || room.code.code !== code || room.code.expires < wallNow() || !rooms.has(room.key)) {
      send(c, { t: 'error', reason: 'bad-code' });
      return;
    }
    send(c, { t: 'room', room: room.secret });
  }

  // ---------- messages ----------

  function onMessage(c: Client, raw: string): void {
    if (!allow(c.bucket, wallNow(), 300, 600)) return; // too frequent: drop
    if (raw.length > MAX_MESSAGE) return;
    let m: unknown;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isObj(m)) return;
    switch (m.t) {
      case 'ping':
        if (typeof m.id === 'number' && Number.isFinite(m.id) && typeof m.t0 === 'number' && Number.isFinite(m.t0)) {
          send(c, { t: 'pong', id: m.id, t0: m.t0, ts: sharedNow() });
        }
        return;
      case 'join':
        if (typeof m.room === 'string' && SECRET_RE.test(m.room) && typeof m.id === 'string' && ID_RE.test(m.id)) joinRoom(c, m.room, m.id);
        else send(c, { t: 'error', reason: 'bad-message' });
        return;
      case 'send': {
        const room = c.room;
        if (!room || !c.id || !isObj(m.m)) return;
        const to = m.to;
        if (to !== undefined && (typeof to !== 'string' || !ID_RE.test(to))) return;
        const out = JSON.stringify({ t: 'msg', from: c.id, m: m.m });
        if (typeof to === 'string') {
          const target = room.clients.get(to);
          if (target && target !== c && target.ws.readyState === WebSocket.OPEN) target.ws.send(out);
        } else {
          for (const other of room.clients.values()) if (other !== c && other.ws.readyState === WebSocket.OPEN) other.ws.send(out);
        }
        return;
      }
      case 'code':
        if (c.room) send(c, { t: 'code', ...makeCode(c.room) });
        return;
      case 'redeem':
        if (typeof m.code === 'string' && m.code.length <= 20) redeem(c, m.code);
        return;
      default:
        return;
    }
  }

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, ip: string) => {
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    const c: Client = { ws, ip, id: null, room: null, bucket: { tokens: 600, last: wallNow() }, alive: true };
    clients.add(c);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      onMessage(c, data.toString());
    });
    ws.on('pong', () => (c.alive = true));
    ws.on('close', () => {
      clients.delete(c);
      leaveRoom(c);
      const n = (perIp.get(ip) ?? 1) - 1;
      if (n <= 0) perIp.delete(ip);
      else perIp.set(ip, n);
    });
    ws.on('error', () => ws.terminate());
  });

  // Drop connections that stopped answering (a phone that walked away).
  const keepAlive = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
    const now = wallNow();
    for (const [code, room] of codes) if (!room.code || room.code.expires < now) {
      codes.delete(code);
      if (room.code?.code === code) room.code = null;
    }
    for (const [ip, b] of redeemBuckets) if (now - b.last > 120_000) redeemBuckets.delete(ip);
  }, 10_000);
  keepAlive.unref();

  return new Promise((ok) => {
    server.listen(o.port ?? 8787, o.host ?? '0.0.0.0', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : (o.port ?? 8787);
      ok({
        port,
        server,
        roomCount: () => rooms.size,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(keepAlive);
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            server.close(() => done());
          }),
      });
    });
  });
}
