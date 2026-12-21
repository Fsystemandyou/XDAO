/**
 * A ZIP of files as they are (no packing: MP4 does not get smaller), written while it is sent.
 * Its length is known before the first byte, so the browser shows how much is left.
 */
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';

export interface ZipEntry { name: string; path: string; bytes: number }

/** Plain ZIP counts in four bytes: a bigger whole is refused before it starts. */
export const ZIP_MAX_BYTES = 4_000_000_000;

const UTF8_AND_LATER_SIZES = 0x0808;

function dosTime(at: Date): { time: number; date: number } {
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((Math.max(1980, at.getFullYear()) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

const named = (entries: ZipEntry[]) => entries.map((e) => ({ ...e, raw: Buffer.from(e.name, 'utf8') }));

export function zipLength(entries: ZipEntry[]): number {
  return named(entries).reduce((sum, e) => sum + 30 + e.raw.length + e.bytes + 16 + 46 + e.raw.length, 22);
}

export function zipStream(entries: ZipEntry[], at = new Date()): Readable {
  const { time, date } = dosTime(at);
  const all = named(entries);
  return Readable.from(
    (async function* () {
      let offset = 0;
      const central: Buffer[] = [];
      for (const e of all) {
        const head = Buffer.alloc(30);
        head.writeUInt32LE(0x04034b50, 0);
        head.writeUInt16LE(20, 4);
        head.writeUInt16LE(UTF8_AND_LATER_SIZES, 6);
        head.writeUInt16LE(0, 8);
        head.writeUInt16LE(time, 10);
        head.writeUInt16LE(date, 12);
        head.writeUInt16LE(e.raw.length, 26);
        yield head;
        yield e.raw;
        let crc = 0;
        let size = 0;
        for await (const piece of createReadStream(e.path) as AsyncIterable<Buffer>) {
          crc = crc32(piece, crc);
          size += piece.length;
          yield piece;
        }
        // A file that changed under the ZIP would break every offset after it.
        if (size !== e.bytes) throw new Error(`${e.name}: файл изменился во время отправки`);
        const tail = Buffer.alloc(16);
        tail.writeUInt32LE(0x08074b50, 0);
        tail.writeUInt32LE(crc >>> 0, 4);
        tail.writeUInt32LE(size, 8);
        tail.writeUInt32LE(size, 12);
        yield tail;
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(20, 4);
        entry.writeUInt16LE(20, 6);
        entry.writeUInt16LE(UTF8_AND_LATER_SIZES, 8);
        entry.writeUInt16LE(0, 10);
        entry.writeUInt16LE(time, 12);
        entry.writeUInt16LE(date, 14);
        entry.writeUInt32LE(crc >>> 0, 16);
        entry.writeUInt32LE(size, 20);
        entry.writeUInt32LE(size, 24);
        entry.writeUInt16LE(e.raw.length, 28);
        entry.writeUInt32LE(offset, 42);
        central.push(entry, e.raw);
        offset += 30 + e.raw.length + size + 16;
      }
      const dirBytes = central.reduce((s, b) => s + b.length, 0);
      yield* central;
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(all.length, 8);
      end.writeUInt16LE(all.length, 10);
      end.writeUInt32LE(dirBytes, 12);
      end.writeUInt32LE(offset, 16);
      yield end;
    })(),
  );
}
