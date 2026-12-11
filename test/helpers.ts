import { deflateRawSync } from 'node:zlib';

/** Сырой строитель записей и архивов: НЕ использует код библиотеки, чтобы тесты были независимыми. */
export const dirEntry = (nameOffset: number, first: number, count: number): Buffer => {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(nameOffset, 0);
  b.writeUInt32LE(0x7fffff00, 4);
  b.writeUInt32LE(first, 8);
  b.writeUInt32LE(count, 12);
  return b;
};

const u24 = (b: Buffer, at: number, v: number) => { b[at] = v & 255; b[at + 1] = (v >> 8) & 255; b[at + 2] = (v >> 16) & 255; };

export const binEntry = (nameOffset: number, storedSize: number, blocks: number, size: number, enc = 0): Buffer => {
  const b = Buffer.alloc(16);
  b.writeUInt16LE(nameOffset, 0);
  u24(b, 2, storedSize);
  u24(b, 5, blocks);
  b.writeUInt32LE(size, 8);
  b.writeUInt32LE(enc, 12);
  return b;
};

export const resEntry = (nameOffset: number, storedSize: number, blocks: number, sys: number, gfx: number): Buffer => {
  const b = Buffer.alloc(16);
  b.writeUInt16LE(nameOffset, 0);
  u24(b, 2, storedSize);
  u24(b, 5, blocks | 0x800000);
  b.writeUInt32LE(sys, 8);
  b.writeUInt32LE(gfx, 12);
  return b;
};

export const rsc7 = (version: number, sys: number, gfx: number, payload: Buffer): Buffer => {
  const h = Buffer.alloc(16);
  h.writeUInt32LE(0x37435352, 0);
  h.writeUInt32LE(version, 4);
  h.writeUInt32LE(sys, 8);
  h.writeUInt32LE(gfx, 12);
  return Buffer.concat([h, deflateRawSync(payload)]);
};

export interface RawArchive { entries: Buffer[]; names: string; blocks?: Record<number, Buffer>; encryption?: number; magic?: number }

/** Собирает архив: заголовок, таблица, имена (до 16), данные по блокам 512. */
export function rawArchive(spec: RawArchive): Buffer {
  const names = Buffer.from(spec.names, 'latin1');
  const namesLength = Math.ceil(names.length / 16) * 16;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(spec.magic ?? 0x52504637, 0);
  head.writeUInt32LE(spec.entries.length, 4);
  head.writeUInt32LE(namesLength, 8);
  head.writeUInt32LE(spec.encryption ?? 0x4e45504f, 12);
  const toc = Buffer.concat(spec.entries);
  const namesPadded = Buffer.alloc(namesLength);
  names.copy(namesPadded);
  const front = Buffer.concat([head, toc, namesPadded]);
  const blocks = spec.blocks ?? {};
  const maxBlock = Math.max(0, ...Object.keys(blocks).map((k) => Number(k) + Math.ceil((blocks[Number(k)] as Buffer).length / 512)));
  const total = Math.max(Math.ceil(front.length / 512), maxBlock) * 512;
  const out = Buffer.alloc(total);
  front.copy(out, 0);
  for (const [k, data] of Object.entries(blocks)) data.copy(out, Number(k) * 512);
  return out;
}
