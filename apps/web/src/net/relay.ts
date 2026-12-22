/**
 * Talking to the relay over a WebSocket. Implements the core Transport, and
 * reconnects by itself: the Session above never notices a short drop except
 * that messages pause (touches are re-sent until confirmed anyway).
 */
import { RELAY, type PeerMsg, type PingMsg, type Transport } from '@tile/core';

export type RelayProblem = 'full' | 'bad-code' | 'slow-down' | 'bad-message' | 'replaced' | 'unreachable';
export type LinkState = 'connecting' | 'open' | 'retrying' | 'stopped';

export function relayUrl(): string {
  const override = import.meta.env.VITE_RELAY_URL as string | undefined;
  if (override) return override;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class RelayTransport implements Transport {
  private ws: WebSocket | null = null;
  private msgHandlers: ((from: string, data: unknown) => void)[] = [];
  private peerHandlers: ((ids: string[]) => void)[] = [];
  private stateHandlers: ((s: LinkState, p?: RelayProblem) => void)[] = [];
  private codeWaiters: ((c: { code: string; expiresIn: number }) => void)[] = [];
  private closed = false;
  private attempt = 0;
  private retryTimer = 0;
  state: LinkState = 'connecting';
  problem: RelayProblem | undefined;

  constructor(
    readonly id: string,
    private readonly secret: string,
    private readonly url = relayUrl(),
  ) {
    this.connect();
  }

  // ---------- Transport ----------

  send(msg: PeerMsg | PingMsg, to?: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return; // dropped; the session resends what matters
    if (msg.t === 'ping') ws.send(JSON.stringify(msg));
    else ws.send(JSON.stringify(to === undefined ? { t: 'send', m: msg } : { t: 'send', to, m: msg }));
  }

  onMessage(cb: (from: string, data: unknown) => void): void {
    this.msgHandlers.push(cb);
  }

  onPeers(cb: (ids: string[]) => void): void {
    this.peerHandlers.push(cb);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.ws?.close(1000, 'bye');
    this.setState('stopped');
  }

  // ---------- extras ----------

  onState(cb: (s: LinkState, p?: RelayProblem) => void): void {
    this.stateHandlers.push(cb);
  }

  /** Ask for this room's short code (shared by every screen for 10 minutes). */
  requestCode(): Promise<{ code: string; expiresIn: number }> {
    return new Promise((ok) => {
      this.codeWaiters.push(ok);
      this.ws?.send(JSON.stringify({ t: 'code' }));
    });
  }

  // ---------- connection ----------

  private setState(s: LinkState, p?: RelayProblem): void {
    this.state = s;
    this.problem = p;
    for (const h of this.stateHandlers) h(s, p);
  }

  private connect(): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.retry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'join', room: this.secret, id: this.id }));
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data.length > 300 * 1024) return;
      let m: unknown;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      this.handle(m);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closed) return;
      // Another tab or a reload took over this device's place: stop quietly.
      if (e.code === 4000) {
        this.closed = true;
        this.setState('stopped', 'replaced');
        return;
      }
      this.retry();
    };
  }

  private retry(): void {
    if (this.closed) return;
    this.attempt++;
    this.setState('retrying', this.attempt > 3 ? 'unreachable' : undefined);
    // 0.25 s, 0.5 s, 1 s, 2 s, then every 4 s, with a little randomness so a
    // whole room does not knock at once after the relay restarts.
    const wait = Math.min(4000, 250 * 2 ** (this.attempt - 1)) * (0.8 + Math.random() * 0.4);
    this.retryTimer = window.setTimeout(() => this.connect(), wait);
  }

  private handle(m: unknown): void {
    if (!isObj(m)) return;
    switch (m.t) {
      case 'welcome':
        this.attempt = 0;
        this.setState('open');
        return;
      case 'pong':
        for (const h of this.msgHandlers) h(RELAY, m);
        return;
      case 'peers':
        if (Array.isArray(m.ids) && m.ids.every((i) => typeof i === 'string')) for (const h of this.peerHandlers) h(m.ids as string[]);
        return;
      case 'msg':
        if (typeof m.from === 'string') for (const h of this.msgHandlers) h(m.from, m.m);
        return;
      case 'code':
        if (typeof m.code === 'string' && typeof m.expiresIn === 'number') {
          const c = { code: m.code, expiresIn: m.expiresIn };
          for (const w of this.codeWaiters.splice(0)) w(c);
        }
        return;
      case 'error':
        if (m.reason === 'full') {
          this.closed = true;
          this.ws?.close();
          this.setState('stopped', 'full');
        }
        return;
    }
  }
}

/** Swap a short code for the room's secret. Rejects with a RelayProblem. */
export function redeemCode(code: string, url = relayUrl()): Promise<string> {
  return new Promise((ok, fail) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      fail('unreachable' satisfies RelayProblem);
      return;
    }
    const timer = window.setTimeout(() => {
      ws.close();
      fail('unreachable' satisfies RelayProblem);
    }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'redeem', code }));
    ws.onerror = () => {
      clearTimeout(timer);
      fail('unreachable' satisfies RelayProblem);
    };
    ws.onmessage = (e) => {
      let m: unknown;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (!isObj(m)) return;
      clearTimeout(timer);
      ws.close();
      if (m.t === 'room' && typeof m.room === 'string') ok(m.room);
      else fail((m.reason as RelayProblem) ?? 'bad-code');
    };
  });
}
