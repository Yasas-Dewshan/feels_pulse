const zlib = require('zlib');
const { nativeImage } = require('electron');

// Minimal CRC32 for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp 32x32 rounded dark-indigo badge with a glowing cyan/emerald pulse dot.
 * If hasUrgent is true, adds a bright coral-red alert dot in the top-right corner.
 */
function createTrayIcon(hasUrgent = false) {
  const size = 32;
  const raw = Buffer.alloc(size * (1 + size * 4));

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0

    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x - 15.5;
      const dy = y - 15.5;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Default transparent
      let r = 0, g = 0, b = 0, a = 0;

      // Outer circular badge (radius 14)
      if (dist <= 14.2) {
        // Gradient from indigo (#4f46e5) to cyan (#06b6d4)
        const t = (x + y) / (2 * size);
        r = Math.round(79 * (1 - t) + 6 * t);
        g = Math.round(70 * (1 - t) + 182 * t);
        b = Math.round(229 * (1 - t) + 212 * t);
        a = dist > 13.2 ? Math.round((14.2 - dist) * 255) : 255;

        // Inner dark core (radius 10.5)
        if (dist <= 10.5) {
          r = 15;
          g = 23;
          b = 42;
          a = 255;
        }

        // Stylized "F" / checkmark pulse in white-cyan
        const inVert = x >= 11 && x <= 13 && y >= 9 && y <= 22;
        const inTop = y >= 9 && y <= 11 && x >= 11 && x <= 21;
        const inMid = y >= 15 && y <= 17 && x >= 11 && x <= 19;
        if (inVert || inTop || inMid) {
          r = 224;
          g = 242;
          b = 254;
          a = 255;
        }
      }

      // Optional urgent red notification badge in top-right
      if (hasUrgent) {
        const udx = x - 24;
        const udy = y - 8;
        const udist = Math.sqrt(udx * udx + udy * udy);
        if (udist <= 5.5) {
          r = 239;
          g = 68;
          b = 68;
          a = udist > 4.5 ? Math.round((5.5 - udist) * 255) : 255;
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);

  return nativeImage.createFromBuffer(png);
}

module.exports = { createTrayIcon };
