import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { RpfFormatError, RpfLimitError } from './errors.ts';
import {
  BLOCK_SIZE,
  DIRECTORY_MARKER,
  ENCRYPTION_OPEN,
  ENTRY_SIZE,
  HEADER_SIZE,
  MAGIC,
  MAX_U24,
  NAMES_ALIGN,
  RESOURCE_FLAG,
  RSC7_HEADER_SIZE,
  RSC7_MAGIC,
  alignUp,
  writeU24,
} from './format.ts';

export interface AddFileOptions {
  /**
   * `true` — всегда сжимать, `false` — хранить как есть,
   * `'auto'` (по умолчанию) — сжимать, только если стало меньше; вложенные .rpf не сжимаются никогда.
   */
  compress?: boolean | 'auto';
}

export interface ResourceInput {
  version: number;
  systemFlags: number;
  graphicsFlags: number;
  /** Несжатая полезная нагрузка; сжатие выполняет библиотека. */
  data: Uint8Array;
}

interface FileNode {
  kind: 'binary' | 'resource';
  name: string;
  binary?: { data: Uint8Array; compress: boolean | 'auto' };
  resource?: ResourceInput;
}

interface DirNode {
  kind: 'directory';
  name: string;
  dirs: Map<string, DirNode>;
  files: Map<string, FileNode>;
}

type Node = DirNode | FileNode;

interface Planned {
  node: Node;
  /** Для файлов: что будет записано в архив, уже готовое. */
  stored?: Buffer;
  size?: number;
  compressed?: boolean;
  nameOffset: number;
  firstChild: number;
  childCount: number;
}

const byName = (a: Node, b: Node): number => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

function splitPath(path: string): string[] {
  const parts = path.replaceAll('\\', '/').split('/').filter((p) => p.length > 0);
  if (parts.length === 0) throw new RpfFormatError('пустой путь');
  for (const part of parts) {
    if (part === '.' || part === '..') throw new RpfFormatError(`недопустимый компонент пути: «${part}»`);
    if (/[\u0000-\u001f]/.test(part)) throw new RpfFormatError('в имени есть управляющие символы');
  }
  return parts;
}

/**
 * Сборщик нешифрованного RPF7. Все файлы хранятся в памяти до `build()`/`writeFile()`.
 * Порядок записей в таблице: каталоги и файлы вместе, по имени без учёта регистра, обход в ширину.
 */
export class RpfBuilder {
  private root: DirNode = { kind: 'directory', name: '', dirs: new Map(), files: new Map() };

  addDirectory(path: string): this {
    this.ensureDir(splitPath(path));
    return this;
  }

  addFile(path: string, data: Uint8Array, options: AddFileOptions = {}): this {
    const parts = splitPath(path);
    const name = parts[parts.length - 1] as string;
    const dir = this.ensureDir(parts.slice(0, -1));
    this.assertFree(dir, name);
    dir.files.set(name.toLowerCase(), { kind: 'binary', name, binary: { data, compress: options.compress ?? 'auto' } });
    return this;
  }

  addResource(path: string, resource: ResourceInput): this {
    const parts = splitPath(path);
    const name = parts[parts.length - 1] as string;
    const dir = this.ensureDir(parts.slice(0, -1));
    this.assertFree(dir, name);
    dir.files.set(name.toLowerCase(), { kind: 'resource', name, resource });
    return this;
  }

  /** Собрать архив целиком в память. */
  build(): Buffer {
    const { header, stored } = this.plan();
    return Buffer.concat([header, ...stored]);
  }

  /**
   * Записать архив на диск безопасно: данные идут во временный файл рядом, затем fsync и переименование.
   * При сбое на любом шаге прежний файл по этому пути остаётся нетронутым.
   */
  writeFile(path: string): void {
    const { header, stored } = this.plan();
    const temp = join(dirname(path), `.${Math.random().toString(36).slice(2)}.partial`);
    const fd = openSync(temp, 'wx');
    try {
      for (const chunk of [header, ...stored]) {
        let done = 0;
        while (done < chunk.length) done += writeSync(fd, chunk, done, chunk.length - done);
      }
      fsyncSync(fd);
    } catch (error) {
      closeSync(fd);
      try { unlinkSync(temp); } catch { /* временный файл уже недоступен */ }
      throw error;
    }
    closeSync(fd);
    try {
      renameSync(temp, path);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* ничего */ }
      throw error;
    }
  }

  private ensureDir(parts: string[]): DirNode {
    let dir = this.root;
    for (const part of parts) {
      const key = part.toLowerCase();
      if (dir.files.has(key)) throw new RpfFormatError(`«${part}» уже занято файлом`);
      let next = dir.dirs.get(key);
      if (!next) {
        next = { kind: 'directory', name: part, dirs: new Map(), files: new Map() };
        dir.dirs.set(key, next);
      }
      dir = next;
    }
    return dir;
  }

  private assertFree(dir: DirNode, name: string): void {
    const key = name.toLowerCase();
    if (dir.files.has(key) || dir.dirs.has(key)) throw new RpfFormatError(`«${name}» уже существует`);
  }

  private plan(): { header: Buffer; stored: Buffer[] } {
    // 1. Обход в ширину: индексы записей, дети каждого каталога идут подряд.
    const planned: Planned[] = [];
    const queue: DirNode[] = [this.root];
    planned.push({ node: this.root, nameOffset: 0, firstChild: 0, childCount: 0 });
    const dirPlan = new Map<DirNode, Planned>([[this.root, planned[0] as Planned]]);
    for (let q = 0; q < queue.length; q++) {
      const dir = queue[q] as DirNode;
      const children: Node[] = [...dir.dirs.values(), ...dir.files.values()].sort(byName);
      const me = dirPlan.get(dir) as Planned;
      me.firstChild = planned.length;
      me.childCount = children.length;
      for (const child of children) {
        const entry: Planned = { node: child, nameOffset: 0, firstChild: 0, childCount: 0 };
        planned.push(entry);
        if (child.kind === 'directory') {
          dirPlan.set(child, entry);
          queue.push(child);
        }
      }
    }

    // 2. Таблица имён (корень — пустое имя по смещению 0), одинаковые имена хранятся один раз.
    const nameBytes: Buffer[] = [Buffer.from([0])];
    const nameMap = new Map<string, number>([['', 0]]);
    let namesLength = 1;
    for (const entry of planned) {
      const name = entry.node.name;
      let offset = nameMap.get(name);
      if (offset === undefined) {
        const bytes = Buffer.from(`${name}\0`, 'utf8');
        offset = namesLength;
        nameMap.set(name, offset);
        nameBytes.push(bytes);
        namesLength += bytes.length;
      }
      entry.nameOffset = offset;
      if (entry.node.kind !== 'directory' && offset > 0xffff) {
        throw new RpfLimitError('таблица имён слишком велика: смещение имени файла не помещается в 16 бит');
      }
    }
    const namesPadded = alignUp(namesLength, NAMES_ALIGN);
    const names = Buffer.alloc(namesPadded);
    Buffer.concat(nameBytes).copy(names);

    // 3. Подготовка данных файлов (сжатие) — размеры нужны для раскладки.
    for (const entry of planned) {
      const node = entry.node;
      if (node.kind === 'binary' && node.binary) {
        const raw = Buffer.from(node.binary.data.buffer, node.binary.data.byteOffset, node.binary.data.byteLength);
        if (raw.length > 0xffffffff) throw new RpfLimitError(`файл «${node.name}» больше 4 ГиБ`);
        const isNested = node.name.toLowerCase().endsWith('.rpf');
        const mode = node.binary.compress;
        const wantCompress = mode === true || (mode === 'auto' && !isNested && raw.length > 0);
        entry.size = raw.length;
        entry.compressed = false;
        entry.stored = raw;
        if (wantCompress) {
          const packed = deflateRawSync(raw, { level: 9 });
          const fits = packed.length > 0 && packed.length < MAX_U24;
          if (fits && (mode === true || packed.length < raw.length)) {
            entry.stored = packed;
            entry.compressed = true;
          }
        }
      } else if (node.kind === 'resource' && node.resource) {
        const r = node.resource;
        const payload = deflateRawSync(Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength), { level: 9 });
        const header = Buffer.alloc(RSC7_HEADER_SIZE);
        header.writeUInt32LE(RSC7_MAGIC, 0);
        header.writeUInt32LE(r.version >>> 0, 4);
        header.writeUInt32LE(r.systemFlags >>> 0, 8);
        header.writeUInt32LE(r.graphicsFlags >>> 0, 12);
        entry.stored = Buffer.concat([header, payload]);
        if (entry.stored.length >= MAX_U24) {
          throw new RpfLimitError(`ресурс «${node.name}» после сжатия не меньше 16 МБ: формат запрещает такой размер`);
        }
      }
    }

    // 4. Раскладка: данные начинаются с границы 512 после таблиц, каждый файл выровнен по 512.
    const tocBytes = HEADER_SIZE + planned.length * ENTRY_SIZE + namesPadded;
    let cursor = alignUp(tocBytes, BLOCK_SIZE);
    const offsets = new Map<Planned, number>();
    const stored: Buffer[] = [];
    const padFirst = Buffer.alloc(cursor - tocBytes);
    stored.push(names, padFirst);
    for (const entry of planned) {
      if (!entry.stored) continue;
      offsets.set(entry, cursor / BLOCK_SIZE);
      const padded = alignUp(entry.stored.length, BLOCK_SIZE);
      stored.push(entry.stored, Buffer.alloc(padded - entry.stored.length));
      cursor += padded;
    }

    // 5. Заголовок и таблица записей.
    const header = Buffer.alloc(HEADER_SIZE + planned.length * ENTRY_SIZE);
    header.writeUInt32LE(MAGIC, 0);
    header.writeUInt32LE(planned.length, 4);
    header.writeUInt32LE(namesPadded, 8);
    header.writeUInt32LE(ENCRYPTION_OPEN, 12);
    planned.forEach((entry, i) => {
      const at = HEADER_SIZE + i * ENTRY_SIZE;
      const node = entry.node;
      if (node.kind === 'directory') {
        header.writeUInt32LE(entry.nameOffset, at);
        header.writeUInt32LE(DIRECTORY_MARKER, at + 4);
        header.writeUInt32LE(entry.firstChild, at + 8);
        header.writeUInt32LE(entry.childCount, at + 12);
        return;
      }
      const blocks = offsets.get(entry) ?? 0;
      header.writeUInt16LE(entry.nameOffset, at);
      if (node.kind === 'binary') {
        if (blocks > MAX_U24) throw new RpfLimitError('архив больше 8 ГиБ: смещение файла не помещается в 24 бита');
        writeU24(header, at + 2, entry.compressed ? (entry.stored as Buffer).length : 0);
        writeU24(header, at + 5, blocks);
        header.writeUInt32LE(entry.size ?? 0, at + 8);
        header.writeUInt32LE(0, at + 12);
      } else {
        if (blocks >= RESOURCE_FLAG) throw new RpfLimitError('архив больше 4 ГиБ: смещение ресурса не помещается в 23 бита');
        writeU24(header, at + 2, (entry.stored as Buffer).length);
        writeU24(header, at + 5, blocks | RESOURCE_FLAG);
        const r = node.resource as ResourceInput;
        header.writeUInt32LE(r.systemFlags >>> 0, at + 8);
        header.writeUInt32LE(r.graphicsFlags >>> 0, at + 12);
      }
    });

    return { header, stored };
  }
}
