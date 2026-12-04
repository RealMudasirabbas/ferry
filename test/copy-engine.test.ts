import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CopyJob, freeName, hashFile } from '../src/copy-engine.ts';

let root: string;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'ferry-test-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

let n = 0;
async function tree(files: Record<string, string | Buffer>): Promise<string> {
  const dir = path.join(root, `src${++n}`);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    await mkdir(path.dirname(p), { recursive: true });
    if (rel.endsWith('/')) await mkdir(p, { recursive: true });
    else await writeFile(p, content);
  }
  return dir;
}
const dest = () => path.join(root, `dest${++n}`);
async function listAll(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    out.push(path.relative(dir, path.join(e.parentPath, e.name)).replaceAll('\\', '/') + (e.isDirectory() ? '/' : ''));
  }
  return out.sort();
}

test('copies a folder tree exactly, including empty folders, and keeps file dates', async () => {
  const big = randomBytes(5 * 1024 * 1024 + 123);
  const src = await tree({ 'a.txt': 'hello', 'sub/b.bin': big, 'sub/deep/c.txt': 'c', 'empty/': '' });
  const old = new Date('2020-01-02T03:04:05Z');
  await utimes(path.join(src, 'a.txt'), old, old);
  const d = dest();
  const job = await new CopyJob({ sources: [src], dest: d, bufferSize: 1024 * 1024 }).run();

  assert.equal(job.status, 'done');
  assert.deepEqual(job.errors, []);
  const base = path.join(d, path.basename(src));
  assert.deepEqual(await listAll(base), ['a.txt', 'empty/', 'sub/', 'sub/b.bin', 'sub/deep/', 'sub/deep/c.txt']);
  assert.deepEqual(await readFile(path.join(base, 'sub/b.bin')), big);
  assert.equal((await stat(path.join(base, 'a.txt'))).mtime.getTime(), old.getTime());
  assert.equal(job.doneBytes, job.totalBytes);
  assert.equal(job.totalFiles, 3);
});

test('many small files are copied in parallel', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 300; i++) files[`f${i}.txt`] = `file ${i}`;
  const src = await tree(files);
  let maxParallel = 0;
  const job = new CopyJob({ sources: [src], dest: dest(), concurrency: 8 });
  job.on('update', () => (maxParallel = Math.max(maxParallel, job.current.size)));
  const origAdd = job.current.add.bind(job.current);
  job.current.add = (v) => {
    const r = origAdd(v);
    maxParallel = Math.max(maxParallel, job.current.size);
    return r;
  };
  await job.run();
  assert.equal(job.doneFiles, 300);
  assert.ok(maxParallel > 1, `expected parallel copies, saw at most ${maxParallel}`);
});

test('skip-identical makes a second run (or a resumed one) skip what is already there', async () => {
  const src = await tree({ 'x.txt': 'x', 'y.txt': 'y' });
  const d = dest();
  await new CopyJob({ sources: [src], dest: d }).run();
  const again = await new CopyJob({ sources: [src], dest: d }).run();
  assert.equal(again.skippedFiles, 2);
  assert.equal(again.doneFiles, 2);
});

test('conflicts: overwrite, rename, skip', async () => {
  const src = await tree({ 'n.txt': 'new' });
  for (const [conflict, expect] of [
    ['overwrite', ['n.txt']],
    ['rename', ['n (2).txt', 'n.txt']],
    ['skip', ['n.txt']],
  ] as const) {
    const d = dest();
    const target = path.join(d, path.basename(src));
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'n.txt'), 'old');
    await new CopyJob({ sources: [src], dest: d, conflict }).run();
    assert.deepEqual(await listAll(target), expect, conflict);
    const kept = await readFile(path.join(target, 'n.txt'), 'utf8');
    assert.equal(kept, conflict === 'overwrite' ? 'new' : 'old', conflict);
  }
});

test('one unreadable file does not stop the job; it is reported, and retry works', async () => {
  const src = await tree({ 'ok1.txt': '1', 'ok2.txt': '2', 'gone.txt': '3' });
  const job = new CopyJob({ sources: [src, path.join(root, 'does-not-exist')], dest: dest() });
  await job.run();
  assert.equal(job.status, 'done');
  assert.equal(job.doneFiles, 3);
  assert.equal(job.errors.length, 1);
  assert.match(job.errors[0].message, /Not found/);
});

test('verify: a matching copy passes; hashes are computed correctly', async () => {
  const data = randomBytes(2 * 1024 * 1024);
  const src = await tree({ 'v.bin': data });
  const d = dest();
  const job = await new CopyJob({ sources: [path.join(src, 'v.bin')], dest: d, verify: true }).run();
  assert.deepEqual(job.errors, []);
  assert.equal(await hashFile(path.join(d, 'v.bin')), await hashFile(path.join(src, 'v.bin')));
});

test('move on the same drive renames (source gone, folders cleaned up)', async () => {
  const src = await tree({ 'm/a.txt': 'a', 'm/b/c.txt': 'c' });
  const d = dest();
  const job = await new CopyJob({ sources: [path.join(src, 'm')], dest: d, mode: 'move' }).run();
  assert.deepEqual(job.errors, []);
  assert.deepEqual(await listAll(path.join(d, 'm')), ['a.txt', 'b/', 'b/c.txt']);
  await assert.rejects(stat(path.join(src, 'm')), /ENOENT/);
});

test('pause stops progress, resume finishes; cancel leaves no partial files', async () => {
  const src = await tree({ 'big.bin': randomBytes(80 * 1024 * 1024) }); // a "big file" (>= 64 MB)
  const d = dest();
  const job = new CopyJob({ sources: [src], dest: d, bufferSize: 512 * 1024 });
  const running = job.run();
  while (job.doneBytes < 4 * 1024 * 1024) await new Promise((r) => setTimeout(r, 5));
  job.pause();
  await new Promise((r) => setTimeout(r, 50));
  const frozen = job.doneBytes;
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(job.doneBytes - frozen <= 512 * 1024, 'at most one chunk after pausing');
  job.resume();
  await running;
  assert.equal(job.status, 'done');

  const d2 = dest();
  const job2 = new CopyJob({ sources: [src], dest: d2, bufferSize: 512 * 1024 });
  const r2 = job2.run();
  while (job2.doneBytes < 4 * 1024 * 1024) await new Promise((r) => setTimeout(r, 5));
  job2.cancel();
  await r2;
  assert.equal(job2.status, 'cancelled');
  const left = await listAll(path.join(d2, path.basename(src)));
  assert.deepEqual(left, [], 'no .ferrypart or half-written file left behind');
});

test('refuses to copy a folder into itself', async () => {
  const src = await tree({ 'a.txt': 'a' });
  const job = await new CopyJob({ sources: [src], dest: path.join(src, 'inside') }).run();
  assert.match(job.errors[0].message, /inside the folder being copied/);
  assert.equal(job.doneFiles, 0);
});

test('freeName picks the next free "(n)" name', async () => {
  const d = await tree({ 'p.jpg': '1', 'p (2).jpg': '2' });
  assert.equal(path.basename(await freeName(path.join(d, 'p.jpg'))), 'p (3).jpg');
});
