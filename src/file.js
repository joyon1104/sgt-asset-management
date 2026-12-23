import { validateDataset } from './model.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const iterations = 600_000;
export const fileLimit = 8 * 1024 * 1024;
const format = 'sgt-assets';
const header = encoder.encode(`${format}:1:PBKDF2-SHA-256:${iterations}:AES-256-GCM`);

function random(size) {
  return crypto.getRandomValues(new Uint8Array(size));
}

function encodeBase64(bytes) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

function decodeBase64(value) {
  if (typeof value !== 'string') throw new Error('암호화 파일 형식이 올바르지 않습니다.');
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

async function deriveKey(password, salt) {
  if (!globalThis.crypto?.subtle) throw new Error('암호화 파일은 HTTPS 또는 localhost에서 열 수 있습니다.');
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function algorithm(iv) {
  return { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 };
}

async function makeProtection(key, salt) {
  const iv = random(12);
  const proof = await crypto.subtle.encrypt(algorithm(iv), key, random(16));
  return { salt, iv, proof };
}

export async function createProtection(password) {
  const salt = random(16);
  const key = await deriveKey(password, salt);
  return { key, protection: await makeProtection(key, salt) };
}

export async function unlockProtection(password, protection) {
  const key = await deriveKey(password, protection.salt);
  try {
    await crypto.subtle.decrypt(algorithm(protection.iv), key, protection.proof);
  } catch {
    throw new Error('비밀번호가 일치하지 않습니다.');
  }
  return key;
}

function serializeEnvelope(salt, iv, ciphertext) {
  return JSON.stringify({
    format, version: 1, kdf: 'PBKDF2-SHA-256', iterations, cipher: 'AES-256-GCM',
    salt: encodeBase64(salt), iv: encodeBase64(iv), ciphertext: encodeBase64(ciphertext),
  });
}

export async function exportDataset(data, key, protection) {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt(algorithm(iv), key, encoder.encode(JSON.stringify(data)));
  const json = serializeEnvelope(protection.salt, iv, new Uint8Array(encrypted));
  if (json.length > fileLimit) throw new Error('파일 크기가 8MB 한도를 초과했습니다.');
  return json;
}

function parseEnvelope(text) {
  if (typeof text !== 'string' || text.length > fileLimit) throw new Error('8MB 이하의 자산 파일을 선택해 주세요.');
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new Error('자산 파일을 읽을 수 없습니다.');
  }

  if (envelope?.format !== format) throw new Error('이 앱에서 저장한 자산 파일을 선택해 주세요.');
  if (envelope.version !== 1 || envelope.kdf !== 'PBKDF2-SHA-256'
    || envelope.iterations !== iterations || envelope.cipher !== 'AES-256-GCM') {
    throw new Error('지원하지 않는 암호화 파일 버전입니다.');
  }

  let salt;
  let iv;
  let ciphertext;
  try {
    salt = decodeBase64(envelope.salt);
    iv = decodeBase64(envelope.iv);
    ciphertext = decodeBase64(envelope.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new Error();
  } catch {
    throw new Error('암호화 파일이 손상되었거나 형식이 올바르지 않습니다.');
  }
  return { salt, iv, ciphertext };
}

export function normalizeEncryptedFile(text) {
  const { salt, iv, ciphertext } = parseEnvelope(text);
  return serializeEnvelope(salt, iv, ciphertext);
}

export async function importDataset(file, password) {
  if (file.size > fileLimit) throw new Error('8MB 이하의 자산 파일을 선택해 주세요.');
  const { salt, iv, ciphertext } = parseEnvelope(await file.text());

  const key = await deriveKey(password, salt);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(algorithm(iv), key, ciphertext);
  } catch {
    throw new Error('비밀번호가 일치하지 않거나 파일이 손상되었습니다.');
  }
  const data = validateDataset(JSON.parse(decoder.decode(plaintext)), undefined, { allowLegacyJoint: true });
  return { data, protection: await makeProtection(key, salt), encrypted: serializeEnvelope(salt, iv, ciphertext) };
}
