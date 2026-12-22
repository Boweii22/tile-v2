import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

/**
 * This computer's address on the home network, so the QR code works when the
 * page was opened as localhost. Virtual adapters (WSL, Hyper-V, Docker, VPNs)
 * are skipped; Wi-Fi is preferred. TILE_HOST overrides.
 */
function lanHost(): string | null {
  if (process.env.TILE_HOST) return process.env.TILE_HOST;
  const found: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/vethernet|wsl|virtual|vmware|vbox|docker|hyper-v|loopback|tailscale|zerotier/i.test(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) found.push({ name, address: a.address });
    }
  }
  found.sort((a, b) => Number(/wi-?fi|wlan|wireless/i.test(b.name)) - Number(/wi-?fi|wlan|wireless/i.test(a.name)));
  return found[0]?.address ?? null;
}

const https = process.env.HTTPS === '1';
const relayPort = process.env.RELAY_PORT ?? '8787';

export default defineConfig({
  plugins: https ? [basicSsl()] : [],
  define: {
    __LAN_HOST__: JSON.stringify(lanHost()),
  },
  server: {
    host: true,
    port: Number(process.env.PORT ?? 5173),
    proxy: {
      '/ws': { target: `ws://localhost:${relayPort}`, ws: true },
    },
  },
  preview: {
    proxy: {
      '/ws': { target: `ws://localhost:${relayPort}`, ws: true },
    },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        app: resolve(import.meta.dirname, 'index.html'),
        sim: resolve(import.meta.dirname, 'sim.html'),
      },
    },
  },
});
