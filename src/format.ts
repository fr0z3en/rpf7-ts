/**
 * Константы и низкоуровневые помощники формата RPF7.
 *
 * Раскладка (все числа little-endian):
 *   заголовок, 16 байт:  magic(u32) entryCount(u32) namesLength(u32) encryption(u32)
 *   таблица записей:     entryCount * 16 байт
 *   таблица имён:        namesLength байт (строки с нулём на конце, длина кратна 16)
 *   данные файлов:       выравнивание по 512 байт; смещения в таблице заданы в блоках по 512
 *
 * Запись (16 байт), вид определяется u32 по смещению +4:
 *   каталог:  nameOffset(u32)  0x7FFFFF00(u32)  firstChildIndex(u32)  childCount(u32)
 *   бинарный: nameOffset(u16)  storedSize(u24)  offsetBlocks(u24)  size(u32)  encryption(u32)
 *   ресурс:   nameOffset(u16)  storedSize(u24)  offsetBlocks|0x800000(u24)  systemFlags(u32)  graphicsFlags(u32)
 */

export const MAGIC = 0x52504637; // в файле байты "7FPR"
export const ENCRYPTION_NONE = 0;
export const ENCRYPTION_OPEN = 0x4e45504f;
export const ENCRYPTION_AES = 0x0ffffff9;
export const ENCRYPTION_NG = 0x0fefffff;

export const HEADER_SIZE = 16;
export const ENTRY_SIZE = 16;
export const BLOCK_SIZE = 512;
export const NAMES_ALIGN = 16;

export const DIRECTORY_MARKER = 0x7fffff00;
export const RESOURCE_FLAG = 0x800000; // старший бит 24-битного смещения у ресурсов
export const MAX_U24 = 0xffffff;

export const RSC7_MAGIC = 0x37435352; // в файле байты "RSC7"
export const RSC7_HEADER_SIZE = 16;

export function encryptionName(value: number): string {
  switch (value) {
    case ENCRYPTION_NONE:
      return 'NONE';
    case ENCRYPTION_OPEN:
      return 'OPEN';
    case ENCRYPTION_AES:
      return 'AES';
    case ENCRYPTION_NG:
      return 'NG';
    default:
      return `0x${value.toString(16)}`;
  }
}

export function readU24(buf: Uint8Array, at: number): number {
  return (buf[at] ?? 0) | ((buf[at + 1] ?? 0) << 8) | ((buf[at + 2] ?? 0) << 16);
}

export function writeU24(buf: Uint8Array, at: number, value: number): void {
  buf[at] = value & 0xff;
  buf[at + 1] = (value >>> 8) & 0xff;
  buf[at + 2] = (value >>> 16) & 0xff;
}

export function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}
