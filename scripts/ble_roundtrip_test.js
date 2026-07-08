'use strict';
// Offline simulation: firmware .enc stream -> app BLE reassembly -> base64 store
// -> backend base64 decode -> AES-256-GCM decrypt. No network, no DB.

const crypto = require('crypto');

// ── App base64 (ported verbatim from src/utils/base64.ts) ──────────────────────
const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64.length; i++) BASE64_LOOKUP[BASE64.charCodeAt(i)] = i;

function bytesToBase64(bytes) {
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    result += BASE64[b0 >> 2];
    result += BASE64[((b0 & 3) << 4) | (b1 >> 4)];
    result += i + 1 < len ? BASE64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    result += i + 2 < len ? BASE64[b2 & 63] : '=';
  }
  return result;
}

function base64ToBytes(base64) {
  const cleaned = base64.replace(/[\s\r\n]+/g, '');
  if (cleaned.length === 0 || cleaned.length % 4 !== 0) throw new Error('Invalid base64 length');
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const outLen = Math.floor((cleaned.length * 3) / 4) - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i), c1 = cleaned.charCodeAt(i + 1),
          c2 = cleaned.charCodeAt(i + 2), c3 = cleaned.charCodeAt(i + 3);
    const b0 = BASE64_LOOKUP[c0], b1 = BASE64_LOOKUP[c1];
    const b2 = c2 === 61 ? 0 : BASE64_LOOKUP[c2];
    const b3 = c3 === 61 ? 0 : BASE64_LOOKUP[c3];
    out[outIdx++] = (b0 << 2) | (b1 >> 4);
    if (c2 !== 61) out[outIdx++] = ((b1 & 15) << 4) | (b2 >> 2);
    if (c3 !== 61) out[outIdx++] = ((b2 & 3) << 6) | b3;
  }
  return out;
}

// ── Firmware side: build .enc and stream it ─────────────────────────────────────
const KEY = Buffer.from('deadbeefcafebabe0123456789abcdefeedcba9876543210a1b2c3d4e5f60718', 'hex');
const BLE_CHUNK_SIZE = 200;

function makeEncFile(plainStr) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plainStr, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ct, tag]); // [12 IV][ct][16 tag]
}

// Simulate firmware streamFileToApp: notifications, each base64-encoded like ble-plx delivers.
function makeNotifications(encFile) {
  const notifs = [];
  const header = Buffer.from(`LEN:${encFile.length}\n`, 'ascii');
  notifs.push(header.toString('base64'));
  for (let i = 0; i < encFile.length; i += BLE_CHUNK_SIZE) {
    notifs.push(encFile.subarray(i, i + BLE_CHUNK_SIZE).toString('base64'));
  }
  notifs.push(Buffer.from([0x00]).toString('base64')); // EOF sentinel
  return notifs;
}

// ── App side: reassembly (ported from BleManagerService.downloadFile) ───────────
function appReassemble(notifs, isEncryptedDownload) {
  let byteBuffer = [];
  let expectedBytes = -1;
  let headerParsed = false;
  let headerAccumulator = [];
  let done = null;

  const finish = (finalBytes) => { if (done === null) done = finalBytes; };

  const parseLenHeader = () => {
    const headStr = Buffer.from(Uint8Array.from(headerAccumulator)).toString('utf8');
    const newlineIdx = headStr.indexOf('\n');
    if (newlineIdx < 0) return false;
    const headerLine = headStr.slice(0, newlineIdx + 1);
    const m = headerLine.match(/^LEN:(\d+)\n$/);
    if (!m) throw new Error('invalid LEN header');
    expectedBytes = parseInt(m[1], 10);
    const headerByteLen = m[0].length;
    for (let i = headerByteLen; i < headerAccumulator.length; i++) byteBuffer.push(headerAccumulator[i]);
    headerParsed = true;
    headerAccumulator = [];
    return true;
  };

  const tryComplete = () => {
    if (done !== null) return;
    if (expectedBytes >= 0 && byteBuffer.length >= expectedBytes) {
      finish(Uint8Array.from(byteBuffer.slice(0, expectedBytes)));
    }
  };

  for (const value of notifs) {
    if (done !== null) break;
    const chunkBytes = base64ToBytes(value);
    if (!headerParsed) {
      for (const b of chunkBytes) headerAccumulator.push(b);
      if (parseLenHeader()) tryComplete();
      continue;
    }
    for (const b of chunkBytes) byteBuffer.push(b);
    tryComplete();
  }
  return done;
}

// ── Backend side: decrypt (ported from server.js decryptBlob) ───────────────────
function decryptBlob(base64Blob) {
  const blob = Buffer.from(base64Blob, 'base64');
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(12, blob.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

// ── Run tests across many plaintext sizes ───────────────────────────────────────
let pass = 0, fail = 0;
for (let n = 1; n <= 1200; n += 37) {
  const plain = JSON.stringify({
    batch_name: 'batch_20260708120000', kiln_id: 'Kiln-ESP32',
    data_points: Array.from({ length: n % 20 }, (_, k) => ({ time_offset_seconds: k * 5, temperature: 60 + k })),
    pad: 'x'.repeat(n),
  });
  const enc = makeEncFile(plain);
  const notifs = makeNotifications(enc);
  const finalBytes = appReassemble(notifs, true);
  if (!finalBytes) { console.log(`n=${n} FAIL: no finalBytes`); fail++; continue; }
  const storedB64 = bytesToBase64(finalBytes);
  // integrity vs original enc
  const same = Buffer.compare(Buffer.from(finalBytes), enc) === 0;
  try {
    const out = decryptBlob(storedB64);
    if (out === plain && same) pass++;
    else { console.log(`n=${n} FAIL: decrypt-mismatch same=${same}`); fail++; }
  } catch (e) {
    console.log(`n=${n} FAIL decrypt: ${e.message} (bytesSame=${same}, len=${finalBytes.length}/${enc.length})`);
    fail++;
  }
}
console.log(`\nRESULT: pass=${pass} fail=${fail}`);
