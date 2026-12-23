import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { localHandler } from '../scripts/local-server.mjs';
import { createProtection, exportDataset, importDataset } from '../src/file.js';
import { newDataset } from '../src/model.js';
import { readBackup, writeBackup } from '../src/storage.js';

const root = new URL('../', import.meta.url);
const port = 5173;
const host = `localhost:${port}`;

async function serve(handler, path, { method = 'GET', headers = {}, body } = {}) {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  request.url = path;
  request.method = method;
  request.headers = { host, ...headers };
  const result = {};
  await handler(request, {
    writeHead(status, resultHeaders) {
      Object.assign(result, { status, headers: resultHeaders });
      return this;
    },
    end(content) { result.body = content; },
  });
  return result;
}

test('persists the encrypted file across restarts and rejects stale disk writes', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'sgt-local-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let handler = localHandler({ root, dataDir, port });
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/assets');
    const result = await serve(handler, path, {
      ...options,
      headers: Object.fromEntries(new Headers({ Origin: `http://${host}`, ...options.headers })),
    });
    return new Response(result.body, result);
  });

  assert.equal(await readBackup({ metadataOnly: true }), null);
  const password = 'local disk test password';
  const { key, protection } = await createProtection(password);
  const data = newDataset();
  data.assets.push({ id: 'deposit', name: '비공개 예금', ownerId: 'gayeong', categoryId: 'savings' });
  const encrypted = await exportDataset(data, key, protection);
  const first = await writeBackup(encrypted, null);
  const file = join(dataDir, 'latest.assets.json');
  const stored = await readFile(file, 'utf8');
  assert.equal(stored, encrypted);
  assert.doesNotMatch(stored, /비공개 예금|local disk test password/);

  handler = localHandler({ root, dataDir, port });
  assert.equal((await readBackup({ metadataOnly: true })).stamp, first.stamp);
  const reopened = await readBackup();
  assert.deepEqual((await importDataset(new Blob([reopened.encrypted]), password)).data, data);

  const edited = { ...data, revision: 1, snapshots: [{ assetId: 'deposit', asOfDate: '2025-01-01', amountKrw: 100 }] };
  const next = await exportDataset(edited, key, protection);
  const other = await exportDataset(data, key, protection);
  const [saved, stale] = await Promise.all([writeBackup(next, first.stamp), writeBackup(other, first.stamp)]);
  assert.equal([saved, stale].filter(Boolean).length, 1);
  const successful = saved ? next : other;
  assert.equal(await readFile(file, 'utf8'), successful);
  assert.equal(await writeBackup(next, null), null);
  await assert.rejects(writeBackup('{"plaintext":42}', (saved ?? stale).stamp), /암호화 자산 파일/);
  assert.equal(await readFile(file, 'utf8'), successful);
  assert.deepEqual(await readdir(dataDir), ['latest.assets.json']);
});

test('serves the dashboard over loopback and keeps disk paths off the static server', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'sgt-local-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const handler = localHandler({ root, dataDir, port });

  const page = await serve(handler, '/');
  assert.equal(page.status, 200);
  assert.match(String(page.body), /로컬 저장본 열기/);
  const script = await serve(handler, '/src/app.js');
  assert.equal(script.headers['Content-Type'], 'text/javascript; charset=utf-8');
  for (const [, id] of String(script.body).matchAll(/byId\('([\w-]+)'\)/g)) {
    assert(String(page.body).includes(`id="${id}"`), id);
  }

  assert.equal((await serve(handler, '/data/latest.assets.json')).status, 404);
  assert.equal((await serve(handler, '/.git/config')).status, 404);
  assert.equal((await serve(handler, '/api/assets', { headers: { host: 'unknown.example' } })).status, 403);
  assert.equal((await serve(handler, '/api/assets', {
    method: 'PUT', headers: { origin: 'https://unknown.example', 'if-none-match': '*' }, body: '{}',
  })).status, 403);
  assert.equal((await serve(handler, '/api/assets', {
    method: 'PUT', headers: { origin: `http://${host}`, 'content-type': 'application/json' }, body: '{}',
  })).status, 428);
});
