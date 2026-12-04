// Ferry's local server: the PC control page (this PC only) and the phone page (home Wi-Fi, with token).
//   node src/server.ts          → http://localhost:8730
import './threads.ts';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import QRCode from 'qrcode';
import { CopyJob, type CopyOptions, freeName } from './copy-engine.ts';
import { fileURLToPath } from 'node:url';
import { csrfOk, pcRequestAllowed, phoneRequestAllowed, safeFileName } from './security.ts';

const HERE = fileURLToPath(import.meta.url);
const UI = path.join(path.dirname(HERE), '..', 'ui');

export interface ServerOptions {
  port?: number;
  inbox?: string; // where files from the phone are saved
  host?: string;
}

export function createFerryServer(opts: ServerOptions = {}) {
  const port = opts.port ?? 8730;
  const token = randomBytes(16).toString('hex'); // new every start: old QR codes stop working
  const state = {
    inbox: opts.inbox ?? path.join(os.homedir(), 'Downloads', 'From phone'),
    jobs: new Map<string, CopyJob>(),
    shared: new Map<string, { id: string; path: string; name: string; size: number }>(),
    received: [] as { name: string; size: number; at: string }[],
    pending: [] as string[], // paths sent from Explorer's "Send to → Ferry"
    pageSeen: 0, // last time an open Ferry tab asked for the job list
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const remote = req.socket.remoteAddress;
    const send = (status: number, body: unknown, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      // ---------------- phone side ----------------
      if (url.pathname === '/p' || url.pathname.startsWith('/p/')) {
        if (!phoneRequestAllowed(remote, url.searchParams.get('t'), token)) return send(403, { error: 'Scan the QR code on your PC again' });
        if (url.pathname === '/p' && req.method === 'GET') return send(200, await readFile(path.join(UI, 'phone.html')), 'text/html; charset=utf-8');
        if (url.pathname === '/p/api/shared') return send(200, [...state.shared.values()].map(({ id, name, size }) => ({ id, name, size })));
        if (url.pathname.startsWith('/p/dl/')) {
          const item = state.shared.get(url.pathname.slice(6));
          if (!item) return send(404, { error: 'No longer shared' });
          return streamFile(req, res, item.path, item.name);
        }
        if (url.pathname === '/p/upload' && req.method === 'POST') {
          const name = safeFileName(url.searchParams.get('name') ?? 'file');
          await mkdir(state.inbox, { recursive: true });
          const wanted = path.join(state.inbox, name);
          // never overwrite: photo.jpg → photo (2).jpg if the name is taken
          const finalPath = (await stat(wanted).catch(() => null)) ? await freeName(wanted) : wanted;
          const part = finalPath + '.ferrypart';
          try {
            await pipeline(req, createWriteStream(part, { highWaterMark: 1024 * 1024 }));
          } catch (e) {
            await rm(part, { force: true });
            throw e;
          }
          const size = (await stat(part)).size;
          const expected = Number(req.headers['content-length'] ?? size);
          if (size !== expected) {
            await rm(part, { force: true });
            return send(400, { error: 'Upload was interrupted' });
          }
          await rename(part, finalPath);
          state.received.unshift({ name: path.basename(finalPath), size, at: new Date().toISOString() });
          return send(201, { saved: path.basename(finalPath), size });
        }
        return send(404, { error: 'Not found' });
      }

      // ---------------- PC side: this PC only ----------------
      if (!pcRequestAllowed(remote, req.headers.host, port)) return send(403, { error: 'Open Ferry on the PC itself' });
      if (!csrfOk(req.method ?? 'GET', req.headers, port)) return send(403, { error: 'Blocked request' });

      if (url.pathname === '/' && req.method === 'GET') return send(200, await readFile(path.join(UI, 'pc.html')), 'text/html; charset=utf-8');
      if (url.pathname === '/api/drives') return send(200, await drives());
      if (url.pathname === '/api/list') return send(200, await listDir(url.searchParams.get('path') ?? ''));
      if (url.pathname === '/api/status') return send(200, { ok: true, pageOpen: Date.now() - state.pageSeen < 10_000 });
      if (url.pathname === '/api/jobs' && req.method === 'GET') {
        state.pageSeen = Date.now();
        return send(200, [...state.jobs.values()].map((j) => j.snapshot()).reverse());
      }
      if (url.pathname === '/api/jobs' && req.method === 'POST') {
        const body = (await readJson(req)) as CopyOptions;
        if (!Array.isArray(body.sources) || !body.sources.length || typeof body.dest !== 'string' || !body.dest) return send(400, { error: 'Choose what to copy and where to' });
        const job = new CopyJob({ sources: body.sources, dest: body.dest, mode: body.mode, conflict: body.conflict, verify: !!body.verify });
        state.jobs.set(job.id, job);
        job.run().catch(() => {});
        return send(201, job.snapshot());
      }
      const jm = /^\/api\/jobs\/([\w-]+)\/(pause|resume|cancel|retry|forget)$/.exec(url.pathname);
      if (jm && req.method === 'POST') {
        const job = state.jobs.get(jm[1]);
        if (!job) return send(404, { error: 'No such job' });
        if (jm[2] === 'pause') job.pause();
        if (jm[2] === 'resume') job.resume();
        if (jm[2] === 'cancel') job.cancel();
        if (jm[2] === 'retry') job.retryFailed().catch(() => {});
        if (jm[2] === 'forget' && ['done', 'cancelled'].includes(job.status)) state.jobs.delete(job.id);
        return send(200, job.snapshot());
      }
      if (url.pathname === '/api/pending' && req.method === 'POST') {
        const body = (await readJson(req)) as { paths?: string[] };
        state.pending.push(...(body.paths ?? []).filter((p) => typeof p === 'string'));
        return send(200, { pending: state.pending });
      }
      if (url.pathname === '/api/pending' && req.method === 'GET') {
        const p = state.pending;
        state.pending = [];
        return send(200, p);
      }
      if (url.pathname === '/api/phone') {
        const link = `http://${lanAddress() ?? 'localhost'}:${port}/p?t=${token}`;
        return send(200, {
          link,
          lan: lanAddress(),
          qr: await QRCode.toString(link, { type: 'svg', margin: 1, width: 220 }),
          inbox: state.inbox,
          shared: [...state.shared.values()],
          received: state.received.slice(0, 50),
        });
      }
      if (url.pathname === '/api/share' && req.method === 'POST') {
        const body = (await readJson(req)) as { paths?: string[] };
        for (const p of body.paths ?? []) {
          const st = await stat(p).catch(() => null);
          if (!st?.isFile()) continue;
          const id = randomBytes(8).toString('hex');
          state.shared.set(id, { id, path: p, name: path.basename(p), size: st.size });
        }
        return send(200, [...state.shared.values()]);
      }
      const sm = /^\/api\/share\/(\w+)$/.exec(url.pathname);
      if (sm && req.method === 'DELETE') {
        state.shared.delete(sm[1]);
        return send(200, [...state.shared.values()]);
      }
      if (url.pathname === '/api/inbox' && req.method === 'POST') {
        const body = (await readJson(req)) as { dir?: string };
        if (!body.dir) return send(400, { error: 'Choose a folder' });
        state.inbox = body.dir;
        return send(200, { inbox: state.inbox });
      }
      if (url.pathname === '/api/open' && req.method === 'POST') {
        const body = (await readJson(req)) as { path?: string };
        if (body.path && process.platform === 'win32') execFile('explorer.exe', [body.path]);
        return send(200, { ok: true });
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      if (!res.headersSent) send(500, { error: (e as Error).message });
      else res.destroy();
    }
  });

  return {
    server,
    token,
    state,
    listen: () => new Promise<void>((resolve) => server.listen(port, opts.host ?? '0.0.0.0', resolve)),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new Error('Request too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/** Download with resume support (Range), so a big file to the phone can continue after a drop. */
async function streamFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, name: string) {
  const st = await stat(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Number(range[2]) : st.size - 1;
  if (start >= st.size && st.size > 0) {
    res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
    return res.end();
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${st.size}` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file, { start, end, highWaterMark: 1024 * 1024 }), res);
}

async function drives(): Promise<{ path: string; name: string }[]> {
  if (process.platform !== 'win32') return [{ path: '/', name: '/' }];
  const out = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const p = `${letter}:\\`;
    if (await stat(p).catch(() => null)) out.push({ path: p, name: `${letter}:` });
  }
  return out;
}

async function listDir(dir: string) {
  if (!dir) return { path: '', parent: null, entries: (await drives()).map((d) => ({ name: d.name, path: d.path, dir: true, size: 0 })) };
  const entries = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('$') || e.name === 'System Volume Information') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) entries.push({ name: e.name, path: full, dir: true, size: 0 });
    else if (e.isFile()) entries.push({ name: e.name, path: full, dir: false, size: (await stat(full).catch(() => ({ size: 0 }))).size });
  }
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? '' : parent, entries };
}

/** The PC's address on the home network, e.g. 192.168.1.20 (Wi-Fi preferred). */
export function lanAddress(): string | null {
  const nets = os.networkInterfaces();
  const candidates: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(nets)) {
    for (const n of list ?? []) {
      if (n.family === 'IPv4' && !n.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address)) candidates.push({ name, address: n.address });
    }
  }
  candidates.sort((a, b) => Number(/wi-?fi|wlan|wireless/i.test(b.name)) - Number(/wi-?fi|wlan|wireless/i.test(a.name)) || Number(/vethernet|virtual|vmware|hyper-v|wsl/i.test(a.name)) - Number(/vethernet|virtual|vmware|hyper-v|wsl/i.test(b.name)));
  return candidates[0]?.address ?? null;
}

// Started directly: run the server and open the PC page.
if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const ferry = createFerryServer();
  ferry.server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.log('Ferry is already running: opening it.');
      if (process.platform === 'win32' && !process.argv.includes('--no-open')) execFile('cmd', ['/c', 'start', '', 'http://localhost:8730']);
      process.exit(0);
    }
    throw e;
  });
  await ferry.listen();
  console.log(`Ferry is running: http://localhost:8730  (phone: scan the QR code on that page)`);
  if (!process.argv.includes('--no-open') && process.platform === 'win32') execFile('cmd', ['/c', 'start', '', 'http://localhost:8730']);
}
