// The copy engine. Why it beats Explorer:
//  - many files are copied in parallel (Explorer does one at a time: slow for many small files)
//  - big files use large buffers, and only one big file at a time (parallel big files thrash hard disks)
//  - one bad file never stops the job: errors are collected and can be retried
//  - "skip identical" makes an interrupted copy resume instead of starting over
//  - a file only gets its real name once it's complete (written as *.ferrypart, then renamed)
//  - moves on the same drive are instant renames; across drives: copy, (verify), then delete
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { constants as fsc } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, rm, rmdir, stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';

export type Conflict = 'skip-identical' | 'overwrite' | 'rename' | 'skip';
export type JobStatus = 'scanning' | 'copying' | 'paused' | 'done' | 'cancelled';

export interface CopyOptions {
  sources: string[];
  dest: string;
  mode?: 'copy' | 'move';
  conflict?: Conflict;
  verify?: boolean;
  /** How many files are copied at the same time (small files). */
  concurrency?: number;
  bufferSize?: number;
}

interface Item {
  src: string;
  rel: string; // path inside the destination
  size: number;
  mtimeMs: number;
  atimeMs: number;
}

export interface FileError {
  path: string;
  message: string;
}

const BIG_FILE = 64 * 1024 * 1024;
const PART = '.ferrypart';
// Below this size (and without verify) a file is copied with the OS's own CopyFile: one system call,
// dates kept, no per-chunk overhead. That's what makes thousands of small files fast.
const SMALL_FILE = 8 * 1024 * 1024;

export class CopyJob extends EventEmitter {
  readonly id = crypto.randomUUID();
  readonly opts: Required<CopyOptions>;
  status: JobStatus = 'scanning';
  totalFiles = 0;
  totalBytes = 0;
  doneFiles = 0;
  doneBytes = 0;
  skippedFiles = 0;
  errors: FileError[] = [];
  current = new Set<string>();
  startedAt = Date.now();
  finishedAt: number | null = null;
  private items: Item[] = [];
  private dirs: string[] = []; // destination folders to create (keeps empty folders too)
  /** Names already present in each destination folder, read once (avoids one stat() per file). */
  private existing = new Map<string, Set<string>>();
  private srcDirs: string[] = []; // source folders to remove after a move
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;
  private cancelled = false;
  private speedSamples: { t: number; bytes: number }[] = [];

  constructor(opts: CopyOptions) {
    super();
    this.opts = {
      mode: 'copy',
      conflict: 'skip-identical',
      verify: false,
      concurrency: 16,
      bufferSize: 4 * 1024 * 1024,
      ...opts,
    };
    if (!this.opts.sources.length) throw new Error('Nothing to copy');
  }

  pause(): void {
    if (this.status !== 'copying') return;
    this.status = 'paused';
    this.gate = new Promise((r) => (this.openGate = r));
    this.emit('update');
  }

  resume(): void {
    if (this.status !== 'paused') return;
    this.status = 'copying';
    this.openGate?.();
    this.gate = null;
    this.emit('update');
  }

  cancel(): void {
    this.cancelled = true;
    this.openGate?.();
    this.gate = null;
  }

  /** Bytes per second over the last few seconds. */
  speed(): number {
    const s = this.speedSamples;
    if (s.length < 2) return 0;
    const first = s[0];
    const last = s[s.length - 1];
    return last.t > first.t ? ((last.bytes - first.bytes) * 1000) / (last.t - first.t) : 0;
  }

  snapshot() {
    const speed = this.speed();
    return {
      id: this.id,
      status: this.status,
      mode: this.opts.mode,
      sources: this.opts.sources,
      dest: this.opts.dest,
      totalFiles: this.totalFiles,
      totalBytes: this.totalBytes,
      doneFiles: this.doneFiles,
      doneBytes: this.doneBytes,
      skippedFiles: this.skippedFiles,
      errors: this.errors,
      current: [...this.current].slice(0, 5),
      speed,
      eta: speed > 0 ? (this.totalBytes - this.doneBytes) / speed : null,
      elapsed: ((this.finishedAt ?? Date.now()) - this.startedAt) / 1000,
    };
  }

  async run(): Promise<this> {
    await this.scan();
    if (this.cancelled) return this.finish('cancelled');
    this.status = 'copying';
    this.emit('update');
    for (const d of [path.resolve(this.opts.dest), ...this.dirs]) {
      try {
        // what's already there (only files we'd collide with need a closer look)
        this.existing.set(d.toLowerCase(), new Set((await readdir(d).catch(() => [] as string[])).map((x) => x.toLowerCase())));
        await mkdir(d, { recursive: true });
      } catch (e) {
        this.fail(d, e);
      }
    }

    const small = this.items.filter((i) => i.size < BIG_FILE);
    const big = this.items.filter((i) => i.size >= BIG_FILE);
    const ticker = setInterval(() => this.sample(), 500);
    try {
      // Big files one at a time (sequential is fastest on a single disk); small files in parallel.
      await Promise.all([this.pool(big, 1), this.pool(small, this.opts.concurrency)]);
    } finally {
      clearInterval(ticker);
    }
    if (this.opts.mode === 'move' && !this.cancelled) await this.removeEmptySourceDirs();
    return this.finish(this.cancelled ? 'cancelled' : 'done');
  }

  /** Run again for the files that failed (e.g. after closing the program that had them open). */
  async retryFailed(): Promise<this> {
    const failed = new Set(this.errors.map((e) => e.path));
    const again = this.items.filter((i) => failed.has(i.src));
    this.errors = [];
    this.status = 'copying';
    this.finishedAt = null;
    await this.pool(again, this.opts.concurrency);
    return this.finish('done');
  }

  private finish(status: JobStatus): this {
    this.status = status;
    this.finishedAt = Date.now();
    this.current.clear();
    this.emit('update');
    this.emit('done');
    return this;
  }

  private sample(): void {
    this.speedSamples.push({ t: Date.now(), bytes: this.doneBytes });
    if (this.speedSamples.length > 10) this.speedSamples.shift(); // ~5 seconds window
    this.emit('update');
  }

  private fail(p: string, e: unknown): void {
    this.errors.push({ path: p, message: friendlyError(e) });
    this.emit('update');
  }

  // ---------- scanning ----------
  private async scan(): Promise<void> {
    const dest = path.resolve(this.opts.dest);
    for (const source of this.opts.sources) {
      const src = path.resolve(source);
      if (dest === src || dest.startsWith(src + path.sep)) {
        this.fail(src, new Error('The destination is inside the folder being copied'));
        continue;
      }
      try {
        const st = await stat(src);
        const name = path.basename(src) || src.replace(/[:\\/]/g, '');
        if (st.isDirectory()) await this.walk(src, name);
        else this.add(src, name, st);
      } catch (e) {
        this.fail(src, e);
      }
    }
  }

  private async walk(dir: string, rel: string): Promise<void> {
    if (this.cancelled) return;
    this.dirs.push(path.join(this.opts.dest, rel));
    this.srcDirs.push(dir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      return this.fail(dir, e);
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const r = path.join(rel, ent.name);
      if (ent.isDirectory()) await this.walk(full, r);
      else if (ent.isFile()) {
        try {
          this.add(full, r, await stat(full));
        } catch (e) {
          this.fail(full, e);
        }
      }
      // symbolic links and special files are skipped on purpose
    }
  }

  private add(src: string, rel: string, st: { size: number; mtimeMs: number; atimeMs: number }): void {
    this.items.push({ src, rel, size: st.size, mtimeMs: st.mtimeMs, atimeMs: st.atimeMs });
    this.totalFiles++;
    this.totalBytes += st.size;
    if (this.totalFiles % 500 === 0) this.emit('update');
  }

  // ---------- copying ----------
  private async pool(items: Item[], concurrency: number): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < items.length && !this.cancelled) {
        const item = items[next++];
        await this.gate;
        if (this.cancelled) break;
        this.current.add(item.rel);
        try {
          await this.copyOne(item);
        } catch (e) {
          this.fail(item.src, e);
          this.doneBytes += item.size; // count it as processed so progress still reaches 100%
        } finally {
          this.current.delete(item.rel);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  }

  private async copyOne(item: Item): Promise<void> {
    let target = path.join(this.opts.dest, item.rel);
    const known = this.existing.get(path.dirname(path.resolve(target)).toLowerCase());
    // Windows names are case-insensitive. Only stat when the folder listing says the name is taken.
    const maybeThere = !known || known.has(path.basename(target).toLowerCase());
    const existing = maybeThere ? await stat(target).catch(() => null) : null;
    if (existing) {
      const { conflict } = this.opts;
      // FAT/exFAT USB drives store times with 2-second precision
      const identical = existing.size === item.size && Math.abs(existing.mtimeMs - item.mtimeMs) < 2001;
      if (conflict === 'skip' || (conflict === 'skip-identical' && identical)) {
        this.skippedFiles++;
        this.doneFiles++;
        this.doneBytes += item.size;
        if (this.opts.mode === 'move' && identical) await unlink(item.src);
        return;
      }
      if (conflict === 'rename') target = await freeName(target);
    }

    // Moving on the same drive: just rename (instant, whatever the size).
    if (this.opts.mode === 'move' && !existing) {
      try {
        await rename(item.src, target);
        this.doneFiles++;
        this.doneBytes += item.size;
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e; // EXDEV = different drive: copy instead
      }
    }

    if (!known) await mkdir(path.dirname(target), { recursive: true });

    // Fast path for small files: the OS copies them in one call and keeps their dates.
    if (item.size < SMALL_FILE && !this.opts.verify) {
      if (this.cancelled) throw new Error('Cancelled');
      if (existing) await rm(target, { force: true }); // replace even read-only targets
      await copyFile(item.src, target);
      this.doneBytes += item.size;
      if (this.opts.mode === 'move') await unlink(item.src);
      this.doneFiles++;
      return;
    }

    const part = target + PART;
    const srcHash = await this.streamCopy(item, part);
    await utimes(part, item.atimeMs / 1000, item.mtimeMs / 1000); // keep the original dates
    if (this.opts.verify) {
      const destHash = await hashFile(part, this.opts.bufferSize);
      if (destHash !== srcHash) {
        await unlink(part).catch(() => {});
        throw new Error('Verification failed: the copy differs from the original');
      }
    }
    await rename(part, target).catch(async (e) => {
      // Windows can't rename over an existing file that is open elsewhere: replace explicitly.
      if (!existing) throw e;
      await rm(target, { force: true });
      await rename(part, target);
    });
    if (this.opts.mode === 'move') await unlink(item.src);
    this.doneFiles++;
  }

  /** Copies in large chunks, pausing/cancelling between chunks; returns the source's SHA-256 if verifying. */
  private async streamCopy(item: Item, dest: string): Promise<string | null> {
    const hash = this.opts.verify ? createHash('sha256') : null;
    const input = await open(item.src, fsc.O_RDONLY);
    const output = await open(dest, 'w');
    const buf = Buffer.allocUnsafe(Math.min(this.opts.bufferSize, Math.max(item.size, 64 * 1024)));
    let copied = 0;
    try {
      for (;;) {
        if (this.gate) await this.gate;
        if (this.cancelled) throw new Error('Cancelled');
        const { bytesRead } = await input.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        const chunk = buf.subarray(0, bytesRead);
        hash?.update(chunk);
        let written = 0;
        while (written < bytesRead) written += (await output.write(chunk, written, bytesRead - written)).bytesWritten;
        copied += bytesRead;
        this.doneBytes += bytesRead;
      }
    } catch (e) {
      this.doneBytes -= copied; // the partial file is thrown away
      await output.close().catch(() => {});
      await unlink(dest).catch(() => {});
      throw e;
    } finally {
      await input.close().catch(() => {});
    }
    await output.close();
    return hash ? hash.digest('hex') : null;
  }

  private async removeEmptySourceDirs(): Promise<void> {
    // deepest first; rmdir only succeeds on empty folders, so files that failed are never lost
    for (const d of [...this.srcDirs].sort((a, b) => b.length - a.length)) await rmdir(d).catch(() => {});
  }
}

export async function hashFile(file: string, bufferSize = 4 * 1024 * 1024): Promise<string> {
  const h = createHash('sha256');
  const fh = await open(file, 'r');
  const buf = Buffer.allocUnsafe(bufferSize);
  try {
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return h.digest('hex');
}

/** "photo.jpg" → "photo (2).jpg", "photo (3).jpg"… until the name is free. */
export async function freeName(target: string): Promise<string> {
  const { dir, name, ext } = path.parse(target);
  for (let n = 2; ; n++) {
    const candidate = path.join(dir, `${name} (${n})${ext}`);
    if (!(await stat(candidate).catch(() => null))) return candidate;
  }
}

export function friendlyError(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  switch (err?.code) {
    case 'ENOENT':
      return 'Not found (moved or deleted?)';
    case 'EACCES':
    case 'EPERM':
      return 'Access denied (file in use, read-only, or needs admin rights)';
    case 'EBUSY':
      return 'The file is in use by another program';
    case 'ENOSPC':
      return 'The destination drive is full';
    case 'ENAMETOOLONG':
      return 'The path is too long';
    default:
      return err?.message ?? String(e);
  }
}
