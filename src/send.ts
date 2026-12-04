// "Send to → Ferry" in File Explorer runs this with the selected paths.
// It hands them to the running Ferry (starting it if needed) and opens the Ferry page.
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 8730;
const paths = process.argv.slice(2).map((p) => path.resolve(p));
const post = () =>
  fetch(`http://localhost:${PORT}/api/pending`, {
    method: 'POST',
    headers: { 'X-Ferry': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  });

try {
  await post();
} catch {
  // Not running yet: start the server in the background, then try again.
  const server = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.ts');
  spawn(process.execPath, [server, '--no-open'], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      await post();
      break;
    } catch {
      /* still starting */
    }
  }
}
execFile('cmd', ['/c', 'start', '', `http://localhost:${PORT}`]);
