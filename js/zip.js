// Packs files into a ZIP archive without compressing them: photos hardly shrink.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
const crc = (bytes) => (bytes.reduce((c, b) => TABLE[(c ^ b) & 255] ^ (c >>> 8), -1) ^ -1) >>> 0;

// fields: [value, bytes] each, little endian.
function record(...fields) {
  const out = new Uint8Array(fields.reduce((sum, [, size]) => sum + size, 0));
  let at = 0;
  for (const [value, size] of fields) for (let k = 0; k < size; k++) out[at++] = value >>> (8 * k);
  return out;
}

// files: [{ name, blob }]; names in plain ASCII. Returns a Blob.
export async function zip(files) {
  const body = [];
  const list = [];
  let offset = 0;
  let listed = 0;
  for (const { name, blob } of files) {
    const data = new Uint8Array(await blob.arrayBuffer());
    const title = new TextEncoder().encode(name);
    // version, flags, stored, time, date 1.1.1980, checksum, sizes, name length, extra
    const facts = [[20, 2], [0, 2], [0, 2], [0, 2], [33, 2], [crc(data), 4], [data.length, 4], [data.length, 4], [title.length, 2], [0, 2]];
    const head = record([0x04034b50, 4], ...facts);
    const entry = record([0x02014b50, 4], [20, 2], ...facts, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]);
    body.push(head, title, data);
    list.push(entry, title);
    offset += head.length + title.length + data.length;
    listed += entry.length + title.length;
  }
  const end = record([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [listed, 4], [offset, 4], [0, 2]);
  return new Blob([...body, ...list, end], { type: 'application/zip' });
}
