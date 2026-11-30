// A minimal ZIP writer (no dependency, no shell): files are stored (videos, pictures) or deflated (text) with node:zlib.
// Enough for a review bundle; ZIP64 is not written, so the whole archive must stay under 4 GB (the caller caps it lower).
// A big file (an entry with `file` instead of `data`) is never read into memory: its CRC-32 is computed in one streaming
// pass, then it is copied in chunks after its header (stored). All I/O is asynchronous, so the hub keeps answering.
import fs from 'node:fs';
import zlib from 'node:zlib';

let TABLE = null;
// CRC-32 continued from `prev` (0 to start): node's zlib.crc32 when there is one, else a table
function crcSlow(b, prev = 0) {
  if (!TABLE) { TABLE = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TABLE[n] = c >>> 0; } }
  let c = (prev ^ 0xffffffff) >>> 0; for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
}
export const crc32 = (b, prev = 0) => (zlib.crc32 ? zlib.crc32(b, prev) : crcSlow(b, prev)) >>> 0;
export { crcSlow };
const CHUNK = 1 << 20;
async function fileCrc(file) {
  let c = 0, n = 0;
  for await (const b of fs.createReadStream(file, { highWaterMark: CHUNK })) { c = crc32(b, c); n += b.length; }
  return { crc: c >>> 0, size: n };
}
function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
const STORED = /\.(mp4|mov|webm|jpe?g|png|gif|webp|zip|mp3|m4a)$/i;
// entries: [{ name: 'folder/file.ext' ('/' separated), data: Buffer, store?: true } | { name, file: path (stored, streamed) }]
// → the archive written to `file` (through a .part file, removed when anything fails)
export async function writeZip(file, entries, { now = new Date() } = {}) {
  const { time, date } = dosTime(now), central = [];
  const tmp = file + '.part';
  const fh = await fs.promises.open(tmp, 'w');
  let offset = 0;
  const put = async b => { await fh.write(b); offset += b.length; if (offset > 0xffffffff) throw new Error('The archive would be larger than 4 GB'); };
  try {
    for (const e of entries) {
      const name = Buffer.from(String(e.name).replace(/\\/g, '/'), 'utf8');
      let crc, size, body = null, method;
      if (e.file != null) { ({ crc, size } = await fileCrc(e.file)); method = 0; }
      else {
        const raw = e.data; crc = crc32(raw); size = raw.length;
        const store = e.store || STORED.test(e.name);
        body = store ? raw : zlib.deflateRawSync(raw, { level: 6 }); method = store ? 0 : 8;
      }
      const csize = body ? body.length : size;
      if (size > 0xffffffff || csize > 0xffffffff) throw new Error('A file is larger than 4 GB');
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(csize, 18);
      local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
      const at = offset;
      await put(local); await put(name);
      if (body) await put(body);
      else {
        // the second pass copies the same bytes; a file that changed in between is refused (its CRC would be wrong)
        let n = 0, c = 0;
        for await (const b of fs.createReadStream(e.file, { highWaterMark: CHUNK })) { c = crc32(b, c); n += b.length; await put(b); }
        if (n !== size || (c >>> 0) !== crc) throw new Error(`${e.name} changed while it was being zipped`);
      }
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
      c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(csize, 20); c.writeUInt32LE(size, 24);
      c.writeUInt16LE(name.length, 28); c.writeUInt32LE(at, 42);
      central.push(c, name);
    }
    const cd = Buffer.concat(central), start = offset, end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(start, 16);
    await put(cd); await fh.write(end);
    await fh.close();
  } catch (err) {
    await fh.close().catch(() => { });
    await fs.promises.rm(tmp, { force: true }).catch(() => { });
    throw err;
  }
  await fs.promises.rename(tmp, file);
  return file;
}
// the names in an archive (tests): reads the central directory
export function listZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return [];
  const n = buf.readUInt16LE(eocd + 10); let at = buf.readUInt32LE(eocd + 16); const out = [];
  for (let i = 0; i < n; i++) { const len = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), com = buf.readUInt16LE(at + 32); out.push({ name: buf.toString('utf8', at + 46, at + 46 + len), size: buf.readUInt32LE(at + 24), method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), offset: buf.readUInt32LE(at + 42) }); at += 46 + len + extra + com; }
  return out;
}
