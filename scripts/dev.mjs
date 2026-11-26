// One command for development: API on :4220 (auto-restarting) and the Vite dev server on :4221.
import { spawn } from 'node:child_process';

const api = spawn('npx', ['tsx', 'watch', '--env-file-if-exists=.env', 'server/index.ts'], {
  stdio: 'inherit',
  shell: false,
});
const web = spawn('npx', ['vite', '--config', 'web/vite.config.ts'], {
  stdio: 'inherit',
  shell: false,
});

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  api.kill('SIGTERM');
  web.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
api.on('exit', (c) => stop(c ?? 0));
web.on('exit', (c) => stop(c ?? 0));
