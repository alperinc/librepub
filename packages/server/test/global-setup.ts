import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Worker threads run the built JavaScript, so build core and server first. */
export default function setup(): void {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  execSync('npm run build -w @librepub/core && npm run build -w @librepub/server', { cwd: root, stdio: 'pipe' });
}
