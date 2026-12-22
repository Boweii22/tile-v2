/**
 * Start the relay. Environment:
 *   PORT         (default 8787)
 *   STATIC_DIR   serve the built web app from here (the Docker image sets it)
 *   TRUST_PROXY  set to 1 only behind a reverse proxy you control
 */
import { startRelay } from './relay.ts';

const relay = await startRelay({
  port: Number(process.env.PORT ?? 8787),
  staticDir: process.env.STATIC_DIR || undefined,
  trustProxy: process.env.TRUST_PROXY === '1',
  log: (line) => console.log(new Date().toISOString(), line),
});
console.log(`Relay listening on port ${relay.port}${process.env.STATIC_DIR ? `, serving ${process.env.STATIC_DIR}` : ''}`);

const stop = () => void relay.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
