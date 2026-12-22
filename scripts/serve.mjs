// Serve the built app and the relay on one port, as the Docker image does.
import { spawn } from 'node:child_process';
const env = { ...process.env, STATIC_DIR: process.env.STATIC_DIR ?? 'apps/web/dist' };
spawn(process.execPath, ['apps/relay/src/main.ts'], { stdio: 'inherit', env }).on('exit', (c) => process.exit(c ?? 0));
