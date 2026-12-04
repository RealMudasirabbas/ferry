import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { csrfOk, isPrivateLan, pcRequestAllowed, phoneRequestAllowed, safeFileName } from '../src/security.ts';
import { createFerryServer } from '../src/server.ts';

// ---------- pure security rules ----------
test('only home-network addresses count as LAN', () => {
  for (const a of ['192.168.1.20', '10.0.0.5', '172.16.4.4', '172.31.0.1', '::ffff:192.168.0.9', '127.0.0.1', 'fe80::1']) assert.equal(isPrivateLan(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '203.0.113.5', undefined]) assert.equal(isPrivateLan(a), false, String(a));
});

test('the PC page answers only this PC, through its own address (blocks DNS rebinding)', () => {
  assert.equal(pcRequestAllowed('127.0.0.1', 'localhost:8730', 8730), true);
  assert.equal(pcRequestAllowed('::ffff:127.0.0.1', '127.0.0.1:8730', 8730), true);
  assert.equal(pcRequestAllowed('192.168.1.20', 'localhost:8730', 8730), false); // the phone can't control copies
  assert.equal(pcRequestAllowed('127.0.0.1', 'evil.example:8730', 8730), false); // rebinding attack
});

test('other websites cannot trigger actions (custom header + origin check)', () => {
  assert.equal(csrfOk('GET', {}, 8730), true);
  assert.equal(csrfOk('POST', {}, 8730), false);
  assert.equal(csrfOk('POST', { 'x-ferry': '1', origin: 'https://evil.example' }, 8730), false);
  assert.equal(csrfOk('POST', { 'x-ferry': '1', origin: 'http://localhost:8730' }, 8730), true);
});

test('phone access needs the QR token and a LAN address', () => {
  assert.equal(phoneRequestAllowed('192.168.1.30', 'abc', 'abc'), true);
  assert.equal(phoneRequestAllowed('192.168.1.30', 'abd', 'abc'), false);
  assert.equal(phoneRequestAllowed('192.168.1.30', null, 'abc'), false);
  assert.equal(phoneRequestAllowed('8.8.8.8', 'abc', 'abc'), false);
});

test('file names from the phone cannot escape the receive folder', () => {
  assert.equal(safeFileName('../../Windows/evil.exe'), 'evil.exe');
  assert.equal(safeFileName('..\\..\\x.txt'), 'x.txt');
  assert.equal(safeFileName('a<b>:c?.jpg'), 'a_b__c_.jpg');
  assert.equal(safeFileName('CON.txt'), '_CON.txt');
  assert.equal(safeFileName('photo. '), 'photo');
  assert.equal(safeFileName(''), 'file');
});

// ---------- the running server ----------
let ferry: ReturnType<typeof createFerryServer>;
let inbox: string;
const PORT = 18730;
const BASE = `http://127.0.0.1:${PORT}`;
const pc = (p: string, init: RequestInit = {}) =>
  fetch(BASE + p, { ...init, headers: { 'X-Ferry': '1', 'Content-Type': 'application/json', ...(init.headers ?? {}) } });

before(async () => {
  inbox = await mkdtemp(path.join(os.tmpdir(), 'ferry-inbox-'));
  ferry = createFerryServer({ port: PORT, inbox, host: '127.0.0.1' });
  await ferry.listen();
});
after(async () => {
  await ferry.close();
  await rm(inbox, { recursive: true, force: true });
});

test('PC page and API work locally; actions without the header are refused', async () => {
  assert.equal((await fetch(BASE + '/')).status, 200);
  assert.ok(Array.isArray(await (await fetch(BASE + '/api/drives')).json()));
  const noHeader = await fetch(BASE + '/api/jobs', { method: 'POST', body: '{}' });
  assert.equal(noHeader.status, 403);
  // fetch() won't let us change Host, so use http.request to simulate a DNS-rebinding page
  const forgedStatus = await new Promise<number>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/jobs', headers: { Host: `evil.example:${PORT}` } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    }).on('error', reject);
  });
  assert.equal(forgedStatus, 403);
});

test('a copy job runs through the API', async () => {
  const src = await mkdtemp(path.join(os.tmpdir(), 'ferry-src-'));
  await writeFile(path.join(src, 'hello.txt'), 'hi');
  const dest = await mkdtemp(path.join(os.tmpdir(), 'ferry-dst-'));
  const job = await (await pc('/api/jobs', { method: 'POST', body: JSON.stringify({ sources: [src], dest }) })).json();
  let snap = job;
  for (let i = 0; i < 100 && snap.status !== 'done'; i++) {
    await new Promise((r) => setTimeout(r, 30));
    snap = (await (await fetch(BASE + '/api/jobs')).json()).find((j: { id: string }) => j.id === job.id);
  }
  assert.equal(snap.status, 'done');
  assert.equal(await readFile(path.join(dest, path.basename(src), 'hello.txt'), 'utf8'), 'hi');
  await rm(src, { recursive: true, force: true });
  await rm(dest, { recursive: true, force: true });
});

test('phone: wrong token refused; upload saved safely with a free name; shared files download with resume', async () => {
  const t = ferry.token;
  assert.equal((await fetch(`${BASE}/p?t=wrong`)).status, 403);
  assert.equal((await fetch(`${BASE}/p?t=${t}`)).status, 200);

  const up = (name: string, body: string) => fetch(`${BASE}/p/upload?t=${t}&name=${encodeURIComponent(name)}`, { method: 'POST', body });
  assert.equal((await up('../../evil.txt', 'one')).status, 201);
  assert.equal((await up('evil.txt', 'two')).status, 201);
  assert.deepEqual((await readdir(inbox)).sort(), ['evil (2).txt', 'evil.txt']); // inside the inbox, nothing overwritten
  assert.equal(await readFile(path.join(inbox, 'evil (2).txt'), 'utf8'), 'two');

  const file = path.join(inbox, 'share-me.bin');
  await writeFile(file, Buffer.from('0123456789'));
  const shared = await (await pc('/api/share', { method: 'POST', body: JSON.stringify({ paths: [file] }) })).json();
  const id = shared.find((s: { name: string }) => s.name === 'share-me.bin').id;
  const list = await (await fetch(`${BASE}/p/api/shared?t=${t}`)).json();
  assert.equal(list[0].name, 'share-me.bin');
  assert.equal(list[0].path, undefined); // the phone never sees PC paths
  const full = await fetch(`${BASE}/p/dl/${id}?t=${t}`);
  assert.equal(await full.text(), '0123456789');
  const part = await fetch(`${BASE}/p/dl/${id}?t=${t}`, { headers: { Range: 'bytes=4-' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), '456789');
});
