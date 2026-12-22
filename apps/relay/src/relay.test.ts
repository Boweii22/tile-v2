import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { normaliseCode, startRelay, type Relay } from './relay.ts';

let relay: Relay;
let wall = 1_000_000;
const open: WebSocket[] = [];

beforeEach(async () => {
  wall = 1_000_000;
  relay = await startRelay({ port: 0, host: '127.0.0.1', maxRoom: 3, wallNow: () => wall });
});
afterEach(async () => {
  for (const ws of open.splice(0)) ws.terminate();
  await relay.close();
});

/** A test client that records everything it receives. */
async function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/ws`);
  open.push(ws);
  const got: Record<string, unknown>[] = [];
  const waiters: { pred: (m: Record<string, unknown>) => boolean; ok: (m: Record<string, unknown>) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString()) as Record<string, unknown>;
    got.push(m);
    for (const w of waiters.splice(0)) (w.pred(m) ? w.ok(m) : waiters.push(w));
  });
  await new Promise((ok) => ws.once('open', ok));
  const next = (pred: (m: Record<string, unknown>) => boolean, ms = 2000) =>
    new Promise<Record<string, unknown>>((ok, fail) => {
      const hit = got.find(pred);
      if (hit) {
        got.splice(got.indexOf(hit), 1);
        return ok(hit);
      }
      const timer = setTimeout(() => fail(new Error('timed out')), ms);
      waiters.push({
        pred,
        ok: (m) => {
          clearTimeout(timer);
          got.splice(got.indexOf(m), 1);
          ok(m);
        },
      });
    });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  return { ws, got, next, send };
}

const SECRET = 'abcdefghijklmnopqrstuvwxyz012345';
const t = (type: string) => (m: Record<string, unknown>) => m.t === type;
const quiet = (ms = 150) => new Promise((ok) => setTimeout(ok, ms));

describe('relay', () => {
  it('answers clock pings with its own time', async () => {
    const a = await client();
    a.send({ t: 'ping', id: 1, t0: 42 });
    const p = await a.next(t('pong'));
    expect(p).toMatchObject({ t: 'pong', id: 1, t0: 42 });
    expect(typeof p.ts).toBe('number');
  });

  it('keeps a room list and passes messages to everyone or to one device', async () => {
    const a = await client();
    const b = await client();
    const c = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    await a.next(t('welcome'));
    b.send({ t: 'join', room: SECRET, id: 'b' });
    c.send({ t: 'join', room: SECRET, id: 'c' });
    await c.next(t('welcome'));
    await expect.poll(() => a.got.filter(t('peers')).at(-1)?.ids).toEqual(['b', 'c']);
    b.send({ t: 'send', m: { t: 'hello' } });
    expect(await a.next(t('msg'))).toEqual({ t: 'msg', from: 'b', m: { t: 'hello' } });
    expect(await c.next(t('msg'))).toEqual({ t: 'msg', from: 'b', m: { t: 'hello' } });
    b.send({ t: 'send', to: 'c', m: { t: 'just-c' } });
    expect((await c.next(t('msg'))).m).toEqual({ t: 'just-c' });
    await quiet();
    expect(a.got.filter(t('msg'))).toEqual([]);
    expect(b.got.filter(t('msg'))).toEqual([]); // never echoed back
  });

  it('keeps rooms apart', async () => {
    const a = await client();
    const b = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    b.send({ t: 'join', room: SECRET.replace('a', 'Z'), id: 'b' });
    await b.next(t('welcome'));
    await a.next(t('welcome'));
    a.send({ t: 'send', m: { t: 'x' } });
    await quiet();
    expect(b.got.filter(t('msg'))).toEqual([]);
    expect(relay.roomCount()).toBe(2);
  });

  it('turns away a device when the room is full', async () => {
    const cs = await Promise.all([client(), client(), client(), client()]);
    for (const [i, c] of cs.slice(0, 3).entries()) {
      c.send({ t: 'join', room: SECRET, id: `d${i}` });
      await c.next(t('welcome'));
    }
    cs[3]!.send({ t: 'join', room: SECRET, id: 'late' });
    expect(await cs[3]!.next(t('error'))).toEqual({ t: 'error', reason: 'full' });
  });

  it('closes a room when the last device leaves', async () => {
    const a = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    await a.next(t('welcome'));
    expect(relay.roomCount()).toBe(1);
    a.ws.close();
    await expect.poll(() => relay.roomCount()).toBe(0);
  });

  it('lets a device reconnect with the same id, replacing the old connection', async () => {
    const a = await client();
    const b = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    b.send({ t: 'join', room: SECRET, id: 'b' });
    await b.next(t('welcome'));
    const a2 = await client();
    a2.send({ t: 'join', room: SECRET, id: 'a' });
    await a2.next(t('welcome'));
    await new Promise((ok) => a.ws.once('close', ok));
    b.send({ t: 'send', m: { t: 'after' } });
    expect((await a2.next(t('msg'))).m).toEqual({ t: 'after' });
    // The room still has both, and the old socket closing did not remove the new one.
    await quiet();
    expect(b.got.filter(t('peers')).at(-1)?.ids).toEqual(['a']);
  });

  it('hands out short codes that lead to the room and expire after 10 minutes', async () => {
    const a = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    await a.next(t('welcome'));
    a.send({ t: 'code' });
    const { code } = (await a.next(t('code'))) as { code: string };
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    const b = await client();
    b.send({ t: 'redeem', code: `${code.slice(0, 3).toLowerCase()} ${code.slice(3)}` });
    expect(await b.next(t('room'))).toEqual({ t: 'room', room: SECRET });
    // Asking again soon gives the same code.
    a.send({ t: 'code' });
    expect((await a.next(t('code'))).code).toBe(code);
    wall += 10 * 60_000 + 1;
    b.send({ t: 'redeem', code });
    expect(await b.next(t('error'))).toEqual({ t: 'error', reason: 'bad-code' });
  });

  it('forgets a code when its room closes', async () => {
    const a = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    await a.next(t('welcome'));
    a.send({ t: 'code' });
    const { code } = (await a.next(t('code'))) as { code: string };
    a.ws.close();
    await expect.poll(() => relay.roomCount()).toBe(0);
    const b = await client();
    b.send({ t: 'redeem', code });
    expect(await b.next(t('error'))).toEqual({ t: 'error', reason: 'bad-code' });
  });

  it('rate-limits code guessing', async () => {
    const b = await client();
    for (let i = 0; i < 12; i++) b.send({ t: 'redeem', code: 'AAAAAA' });
    await quiet(300);
    const errs = b.got.filter(t('error')).map((e) => e.reason);
    expect(errs.filter((r) => r === 'bad-code').length).toBe(10);
    expect(errs.filter((r) => r === 'slow-down').length).toBe(2);
  });

  it('ignores malformed, oversized and binary messages', async () => {
    const a = await client();
    const b = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    b.send({ t: 'join', room: SECRET, id: 'b' });
    await b.next(t('welcome'));
    a.ws.send('not json');
    a.ws.send(Buffer.from([1, 2, 3]));
    a.send({ t: 'send', m: 'not an object' });
    a.send({ t: 'send', to: '../b', m: {} });
    a.send({ t: 'join', room: 'short', id: 'x' });
    expect(await a.next(t('error'))).toEqual({ t: 'error', reason: 'bad-message' });
    a.send({ t: 'send', m: { t: 'ok' } });
    expect((await b.next(t('msg'))).m).toEqual({ t: 'ok' });
    expect(b.got.filter(t('msg'))).toEqual([]);
    // Oversized: the socket is closed by the size limit.
    a.ws.send(JSON.stringify({ t: 'send', m: { s: 'x'.repeat(300 * 1024) } }));
    await new Promise((ok) => a.ws.once('close', ok));
  });

  it('drops a flood from one device', async () => {
    const a = await client();
    const b = await client();
    a.send({ t: 'join', room: SECRET, id: 'a' });
    b.send({ t: 'join', room: SECRET, id: 'b' });
    await b.next(t('welcome'));
    for (let i = 0; i < 2000; i++) a.send({ t: 'send', m: { i } });
    await quiet(500);
    const n = b.got.filter(t('msg')).length;
    expect(n).toBeGreaterThan(400);
    expect(n).toBeLessThan(800);
  });

  it('normalises typed codes', () => {
    expect(normaliseCode(' kq4-7mz ')).toBe('KQ47MZ');
  });

  it('serves a health check', async () => {
    const r = await fetch(`http://127.0.0.1:${relay.port}/healthz`);
    expect(await r.text()).toBe('ok');
  });
});

describe('serving the built app', () => {
  it('serves files with safe headers, falls back to index.html, and refuses to leave its folder', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'tile-static-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'a.js'), 'console.log(1)');
    writeFileSync(join(dir, '..', 'secret-outside.txt'), 'nope');
    const r = await startRelay({ port: 0, host: '127.0.0.1', staticDir: dir });
    try {
      const base = `http://127.0.0.1:${r.port}`;
      const home = await fetch(`${base}/`);
      expect(await home.text()).toContain('<title>app</title>');
      expect(home.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(home.headers.get('referrer-policy')).toBe('no-referrer');
      const js = await fetch(`${base}/assets/a.js`);
      expect(js.headers.get('content-type')).toContain('text/javascript');
      expect(js.headers.get('cache-control')).toContain('immutable');
      const deep = await fetch(`${base}/some/route`);
      expect(await deep.text()).toContain('<title>app</title>');
      const escape = await fetch(`${base}/..%2Fsecret-outside.txt`);
      expect(await escape.text()).not.toContain('nope');
      const post = await fetch(`${base}/`, { method: 'POST' });
      expect(post.status).toBe(404);
    } finally {
      await r.close();
    }
  });
});
