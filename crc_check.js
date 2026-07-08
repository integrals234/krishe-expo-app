const fs = require('fs');
let s = fs.readFileSync(process.argv[2], 'utf8').replace(/[^A-Za-z0-9+/=]/g, '');
const b = Buffer.from(s, 'base64');
let crc = 0xffffffff;
for (let i = 0; i < b.length; i++) {
  crc ^= b[i];
  for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
}
crc = (crc ^ 0xffffffff) >>> 0;
console.log('b64 chars   :', s.length);
console.log('decoded len :', b.length, '(expected 952)');
console.log('CRC32       :', crc.toString(16).padStart(8, '0').toUpperCase(), '(firmware 3398255C)');
console.log('IV first12  :', b.slice(0, 12).toString('hex'));
console.log('tag last16  :', b.slice(-16).toString('hex'));
