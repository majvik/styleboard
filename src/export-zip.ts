type Entry = { path: string; data: Blob };
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;
const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i >>> 0;
});

async function checksum(blob: Blob) {
  let crc = U32_MAX;
  for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + 256 * 1024).arrayBuffer());
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC[(crc ^ byte) & 255];
  }
  return (crc ^ U32_MAX) >>> 0;
}

const header = (size: number, sig: number) => {
  const view = new DataView(new ArrayBuffer(size));
  view.setUint32(0, sig, true);
  return {
    bytes: view.buffer,
    u16: (at: number, value: number) => view.setUint16(at, value, true),
    u32: (at: number, value: number) => view.setUint32(at, value, true),
  };
};

/** PKZIP store mode: media is already compressed; retain Blob parts without copying them. */
export async function makeExportZip(entries: readonly Entry[]): Promise<Blob> {
  if (entries.length >= U16_MAX) throw new RangeError('Too many ZIP entries');
  const records: BlobPart[] = [], directory: BlobPart[] = [];
  const paths = new Set<string>();
  const encoder = new TextEncoder();
  let offset = 0, centralSize = 0;
  for (const { path, data } of entries) {
    const key = path.toLowerCase();
    if (!/^[a-z0-9._/-]+$/i.test(path) || path.split('/').some(piece => !piece || piece === '.' || piece === '..')
      || paths.has(key)) throw new Error('Invalid ZIP entry path');
    paths.add(key);
    const name = encoder.encode(path);
    if (name.length > U16_MAX || data.size >= U32_MAX) throw new RangeError('ZIP entry too large');
    const local = header(30, 0x04034b50);
    const central = header(46, 0x02014b50);
    const crc = await checksum(data);
    local.u16(4, 20); central.u16(4, 20); central.u16(6, 20);
    local.u16(6, 0x800); central.u16(8, 0x800); // UTF-8 filenames.
    local.u16(12, 0x21); central.u16(14, 0x21); // Stable DOS date: 1980-01-01.
    local.u32(14, crc); central.u32(16, crc);
    local.u32(18, data.size); local.u32(22, data.size);
    central.u32(20, data.size); central.u32(24, data.size);
    local.u16(26, name.length); central.u16(28, name.length);
    central.u32(42, offset);
    records.push(local.bytes, name, data);
    directory.push(central.bytes, name);
    offset += 30 + name.length + data.size;
    centralSize += 46 + name.length;
    if (offset + centralSize + 22 >= U32_MAX) throw new RangeError('ZIP exceeds the portable size limit');
  }
  const end = header(22, 0x06054b50);
  end.u16(8, entries.length); end.u16(10, entries.length);
  end.u32(12, centralSize); end.u32(16, offset);
  return new Blob([...records, ...directory, end.bytes], { type: 'application/zip' });
}
