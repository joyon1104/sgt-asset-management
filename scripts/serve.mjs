import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { localHandler } from './local-server.mjs';

const root = new URL('../', import.meta.url);
const dataDir = fileURLToPath(new URL('data/', root));
const port = 5173;

const server = createServer(localHandler({ root, dataDir, port }));
server.on('error', error => {
  const message = error.code === 'EADDRINUSE'
    ? `포트 ${port}가 이미 사용 중입니다. 기존 로컬 앱을 열거나 먼저 종료해 주세요.`
    : `로컬 서버를 시작할 수 없습니다. (${error.code ?? error.name})`;
  console.error(message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}/`);
  console.log(`자산 파일: ${dataDir}latest.assets.json`);
});
