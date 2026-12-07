// Runs the production server with the built web studio, as a container would:
// node scripts/serve-built.mjs [port]. Build first: npm run build.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = process.argv[2] ?? '8080';
const child = spawn(process.execPath, ['packages/server/dist/main.js'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, LIBREPUB_PORT: port, LIBREPUB_WEB_ROOT: fileURLToPath(new URL('../apps/web/dist', import.meta.url)) },
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
child.on('exit', (code) => process.exit(code ?? 0));
