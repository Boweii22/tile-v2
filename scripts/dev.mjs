// Run the relay and the web app together. `pnpm dev` (http) or `pnpm dev:https`.
// Stops both when either stops or on Ctrl+C.
import { spawn } from 'node:child_process';

const https = process.argv.includes('--https');
const env = { ...process.env, ...(https ? { HTTPS: '1' } : {}) };
const kids = [
  spawn(process.execPath, ['--watch', 'apps/relay/src/main.ts'], { stdio: 'inherit', env }),
  spawn('pnpm', ['--filter', '@tile/web', 'exec', 'vite', '--open', '/sim.html'], { stdio: 'inherit', env, shell: true }),
];
const stop = () => {
  for (const k of kids) if (!k.killed) k.kill();
};
for (const k of kids) k.on('exit', () => { stop(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
