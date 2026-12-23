const endpoint = '/api/assets';

async function requestFile(options) {
  let response;
  try {
    response = await fetch(endpoint, { ...options, cache: 'no-store' });
  } catch {
    throw new Error('로컬 앱에 연결할 수 없어요. npm start로 실행 중인지 확인해 주세요.');
  }
  if (response.status === 413) throw new Error('8MB 이하의 자산 파일을 사용해 주세요.');
  if (response.status === 400) throw new Error('지원하는 암호화 자산 파일을 사용해 주세요.');
  return response;
}

function metadata(response) {
  const stamp = response.headers.get('ETag');
  const savedAt = response.headers.get('Last-Modified');
  if (!stamp || !savedAt) throw new Error('로컬 파일의 저장 상태를 확인하지 못했어요.');
  return { stamp, savedAt };
}

export async function readBackup({ metadataOnly = false } = {}) {
  const response = await requestFile({ method: metadataOnly ? 'HEAD' : 'GET' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('로컬 자산 파일을 읽지 못했어요.');
  const status = metadata(response);
  return metadataOnly ? status : { ...status, encrypted: await response.text() };
}

export async function writeBackup(encrypted, expectedStamp) {
  const response = await requestFile({
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(expectedStamp ? { 'If-Match': expectedStamp } : { 'If-None-Match': '*' }),
    },
    body: encrypted,
  });
  if (response.status === 412) return null;
  if (!response.ok) throw new Error('로컬 자산 파일에 저장하지 못했어요. 폴더의 쓰기 권한과 여유 공간을 확인해 주세요.');
  return metadata(response);
}

export function readLegacyBackup() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise(resolve => {
    const request = indexedDB.open('sgt-asset-management', 1);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('backup')) {
        db.close();
        resolve(null);
        return;
      }
      const tx = db.transaction('backup', 'readonly');
      const backup = tx.objectStore('backup').get('latest');
      tx.oncomplete = () => {
        db.close();
        resolve(typeof backup.result?.encrypted === 'string' ? backup.result : null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    };
  });
}
