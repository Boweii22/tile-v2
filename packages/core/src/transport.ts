/**
 * The only thing the rest of the system knows about the network.
 * Implementations: the in-page simulator (simnet.ts), the WebSocket relay,
 * and later WebRTC data channels with relay fallback.
 */
import type { PeerMsg, PingMsg } from './protocol.ts';

/** The relay's own address, for clock pings. */
export const RELAY = 'relay';

export interface Transport {
  /** This device's id in the room. */
  readonly id: string;
  /** Send to one device, to the relay (RELAY), or to everyone else when `to` is omitted. */
  send(msg: PeerMsg | PingMsg, to?: string): void;
  /** Every incoming message, still unchecked. `from` is a device id or RELAY. */
  onMessage(cb: (from: string, data: unknown) => void): void;
  /** The full list of other devices in the room, whenever it changes. */
  onPeers(cb: (ids: string[]) => void): void;
  close(): void;
}
