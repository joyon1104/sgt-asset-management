import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileLimit, normalizeEncryptedFile } from '../src/file.js';

const files = new Map([
  ['index.html', 'text/html'],
  ['src/app.js', 'text/javascript'],
  ['src/chart.js', 'text/javascript'],
  ['src/file.js', 'text/javascript'],
  ['src/model.js', 'text/javascript'],
  ['src/sample.js', 'text/javascript'],
  ['src/storage.js', 'text/javascript'],
  ['src/styles.css', 'text/css'],
]);

function stamp(content) {
  return `"${createHash('sha256').update(content).digest('hex')}"`;
}

async function loadFile(path) {
  let file;
  try {
    file = await open(path, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  try {
    const { size, mtime } = await file.stat();
    if (size > fileLimit) throw new Error('자산 파일이 크기 한도를 초과했어요.');
    const content = await file.readFile();
    return { content, stamp: stamp(content), mtime };
  } finally {
    await file.close();
  }
}

async function saveFile(path, encrypted) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(encrypted, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function readRequest(request) {
  if (Number(request.headers['content-length']) > fileLimit) return null;
  const parts = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > fileLimit) return null;
    parts.push(part);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
}

function fileHeaders({ stamp, mtime }) {
  return { ETag: stamp, 'Last-Modified': mtime.toUTCString() };
}

export function localHandler({ root, dataDir, port }) {
  const dataPath = join(dataDir, 'latest.assets.json');
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  let writing = Promise.resolve();

  function replace(encrypted, expected) {
    const task = writing.then(async () => {
      const current = await loadFile(dataPath);
      if ((current?.stamp ?? null) !== expected) return null;
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await saveFile(dataPath, encrypted);
      return { stamp: stamp(encrypted), mtime: new Date() };
    });
    writing = task.catch(() => {});
    return task;
  }

  return async (request, response) => {
    const send = (status, body, headers = {}) => response.writeHead(status, {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
    }).end(body);
    const host = request.headers.host;
    if (!hosts.has(host)) return send(403);

    const origin = `http://${host}`;
    const path = request.url.split('?', 1)[0];
    if (path === '/api/assets') {
      if (request.headers.origin && request.headers.origin !== origin) return send(403);
      try {
        if (request.method === 'GET' || request.method === 'HEAD') {
          const file = await loadFile(dataPath);
          if (!file) return send(404);
          return send(200, request.method === 'HEAD' ? undefined : file.content, {
            'Content-Type': 'application/json; charset=utf-8', ...fileHeaders(file),
          });
        }
        if (request.method !== 'PUT') return send(405);
        if (request.headers.origin !== origin) return send(403);
        if (request.headers['content-type']?.split(';')[0] !== 'application/json') return send(415);

        const match = request.headers['if-match'];
        const noneMatch = request.headers['if-none-match'];
        const creating = match == null && noneMatch === '*';
        if (!creating && !(noneMatch == null && /^"[0-9a-f]{64}"$/.test(match))) return send(428);

        let encrypted;
        try {
          const text = await readRequest(request);
          if (text == null) {
            request.resume();
            return send(413);
          }
          encrypted = normalizeEncryptedFile(text);
        } catch {
          return send(400);
        }
        const saved = await replace(encrypted, creating ? null : match);
        return saved ? send(204, undefined, fileHeaders(saved)) : send(412);
      } catch (error) {
        console.error('로컬 자산 파일을 처리하지 못했습니다.', error.code ?? error.name);
        return send(500);
      }
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') return send(405);
    const name = path === '/' ? 'index.html' : path.slice(1);
    const contentType = files.get(name);
    if (!contentType) return send(404);
    try {
      const body = await readFile(new URL(name, root));
      return send(200, request.method === 'HEAD' ? undefined : body, { 'Content-Type': `${contentType}; charset=utf-8` });
    } catch {
      return send(404);
    }
  };
}
