import { deflateRawSync } from "node:zlib";

/**
 * A minimal ZIP writer that fixes its entries at "stored" (no compression) or
 * optional deflate. flying-free keeps its dependency list small, so this covers
 * the one job it needs: bundle a project's index.html together with the asset
 * files it references so a single download opens and plays offline.
 *
 * It writes the classic ZIP structure (local file header + data per entry, then
 * the central directory and end-of-central-directory record). Filenames are
 * UTF-8 ("version needed 2.0" flag bit 11 set), so `assets/ref-01.png` and
 * Chinese names survive a round trip.
 */
export interface ZipEntry {
  /** Path inside the archive, forward slashes, e.g. "assets/ref-01.png". */
  name: string;
  data: Buffer;
  /** Compress with deflate. Off by default: images/audio are already compressed. */
  compress?: boolean;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** DOS date/time for the header, from a JS Date (local time, 2-second resolution). */
function dosDateTime(date: Date): { time: number; date: number } {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xffff, date: dosDate & 0xffff };
}

/**
 * Build the ZIP bytes for `entries`. Entry order is preserved in the archive,
 * which is what a reader lists (unzip, macOS Archive Utility, Windows Explorer).
 */
export function createZip(entries: ZipEntry[], now = new Date()): Buffer {
  const { time, date } = dosDateTime(now);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const method = entry.compress ? 8 : 0;
    const body = entry.compress ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    // Local file header (30 bytes + name).
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);       // signature
    local.writeUInt16LE(20, 4);               // version needed (2.0, UTF-8 names)
    local.writeUInt16LE(0x0800, 6);           // general purpose flag: UTF-8
    local.writeUInt16LE(method, 8);           // compression method
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);             // CRC-32
    local.writeUInt32LE(body.length, 18);     // compressed size
    local.writeUInt32LE(raw.length, 22);      // uncompressed size
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);               // extra length
    locals.push(local, nameBytes, body);

    // Central directory record (46 bytes + name).
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);     // signature
    central.writeUInt16LE(20, 4);             // version made by
    central.writeUInt16LE(20, 6);             // version needed
    central.writeUInt16LE(0x0800, 8);         // flags: UTF-8
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);             // extra length
    central.writeUInt16LE(0, 32);             // comment length
    central.writeUInt16LE(0, 34);             // disk number start
    central.writeUInt16LE(0, 36);             // internal attrs
    central.writeUInt32LE(0, 38);             // external attrs
    central.writeUInt32LE(offset, 42);        // local header offset
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }

  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);           // end of central directory
  end.writeUInt16LE(0, 4);                    // disk number
  end.writeUInt16LE(0, 6);                    // disk with central directory
  end.writeUInt16LE(entries.length, 8);       // entries on this disk
  end.writeUInt16LE(entries.length, 10);      // total entries
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);              // central directory offset
  end.writeUInt16LE(0, 20);                   // comment length

  return Buffer.concat([...locals, ...centrals, end]);
}
