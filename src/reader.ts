import { inflateRawSync } from 'node:zlib';
import { RpfFormatError, RpfLimitError, RpfUnsupportedError } from './errors.ts';
import {
  BLOCK_SIZE,
  DIRECTORY_MARKER,
  ENCRYPTION_NONE,
  ENCRYPTION_OPEN,
  ENTRY_SIZE,
  HEADER_SIZE,
  MAGIC,
  MAX_U24,
  RSC7_HEADER_SIZE,
  RSC7_MAGIC,
  encryptionName,
  readU24,
} from './format.ts';
import { BufferSource, FileSource, type Source } from './source.ts';

interface BaseEntry {
  /** Номер записи в таблице архива. */
  index: number;
  /** Имя одного компонента пути (у корня пустое). */
  name: string;
  /** Полный путь через «/» (у корня пустой). */
  path: string;
  parent: RpfDirectory | null;
}

export interface RpfDirectory extends BaseEntry {
  kind: 'directory';
  children: RpfEntry[];
}

export interface RpfBinaryFile extends BaseEntry {
  kind: 'binary';
  /** Смещение данных в байтах от начала архива. */
  offset: number;
  /** Сколько байт занимает в архиве (сжатый размер, либо размер, если не сжато). */
  storedSize: number;
  /** Размер после распаковки. */
  size: number;
  compressed: boolean;
  /** Запись зашифрована на уровне файла: такие данные библиотека не читает. */
  encrypted: boolean;
}

export interface RpfResourceFile extends BaseEntry {
  kind: 'resource';
  offset: number;
  /** Размер в архиве, включая 16-байтовый заголовок RSC7. */
  storedSize: number;
  systemFlags: number;
  graphicsFlags: number;
}

export type RpfFile = RpfBinaryFile | RpfResourceFile;
export type RpfEntry = RpfDirectory | RpfFile;

export interface RpfHeader {
  entryCount: number;
  namesLength: number;
  encryption: number;
}

export interface OpenOptions {
  /** Защита от «раздутых» заголовков: больше записей — ошибка. По умолчанию 2 000 000. */
  maxEntries?: number;
}

export interface ReadOptions {
  /** Верхний предел размера распакованного ресурса, байт. По умолчанию 1 ГиБ. */
  maxSize?: number;
}

export interface ResourceData {
  version: number;
  systemFlags: number;
  graphicsFlags: number;
  /** Распакованное содержимое без заголовка RSC7. */
  data: Buffer;
}

export interface VerifyReport {
  ok: boolean;
  checked: number;
  errors: { path: string; message: string }[];
}

const DEFAULT_MAX_ENTRIES = 2_000_000;
const DEFAULT_MAX_RESOURCE = 1024 * 1024 * 1024;

function normalizePath(path: string): string {
  return path
    .replaceAll('\\', '/')
    .split('/')
    .filter((part) => part.length > 0)
    .join('/')
    .toLowerCase();
}

export class RpfArchive {
  readonly header: RpfHeader;
  readonly root: RpfDirectory;
  /** Все записи в порядке таблицы архива; индекс 0 — корневой каталог. */
  readonly entries: RpfEntry[];
  private source: Source;
  private lookup = new Map<string, RpfEntry>();

  private constructor(source: Source, header: RpfHeader, entries: RpfEntry[]) {
    this.source = source;
    this.header = header;
    this.entries = entries;
    this.root = entries[0] as RpfDirectory;
    for (const entry of entries) {
      const key = normalizePath(entry.path);
      if (!this.lookup.has(key)) this.lookup.set(key, entry);
    }
  }

  static open(path: string, options: OpenOptions = {}): RpfArchive {
    const source = new FileSource(path);
    try {
      return RpfArchive.parse(source, options);
    } catch (error) {
      source.close();
      throw error;
    }
  }

  static fromBuffer(data: Uint8Array, options: OpenOptions = {}): RpfArchive {
    return RpfArchive.parse(new BufferSource(data), options);
  }

  private static parse(source: Source, options: OpenOptions): RpfArchive {
    if (source.size < HEADER_SIZE) throw new RpfFormatError('файл короче заголовка RPF7');
    const head = source.read(0, HEADER_SIZE);
    const magic = head.readUInt32LE(0);
    if (magic !== MAGIC) throw new RpfFormatError(`неверная сигнатура 0x${magic.toString(16)}: это не RPF7`);
    const header: RpfHeader = {
      entryCount: head.readUInt32LE(4),
      namesLength: head.readUInt32LE(8),
      encryption: head.readUInt32LE(12),
    };
    if (header.encryption !== ENCRYPTION_OPEN && header.encryption !== ENCRYPTION_NONE) {
      throw new RpfUnsupportedError(
        `архив зашифрован (${encryptionName(header.encryption)}); поддерживаются только нешифрованные (OPEN) архивы`,
      );
    }
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (header.entryCount < 1) throw new RpfFormatError('в архиве нет ни одной записи (нужен хотя бы корень)');
    if (header.entryCount > maxEntries) throw new RpfLimitError(`слишком много записей: ${header.entryCount} > ${maxEntries}`);
    const tocSize = header.entryCount * ENTRY_SIZE;
    if (HEADER_SIZE + tocSize + header.namesLength > source.size) {
      throw new RpfFormatError('таблица записей и имён выходит за пределы файла');
    }
    const toc = source.read(HEADER_SIZE, tocSize);
    const names = source.read(HEADER_SIZE + tocSize, header.namesLength);

    const nameAt = (offset: number): string => {
      if (offset >= names.length) throw new RpfFormatError(`смещение имени ${offset} вне таблицы имён (${names.length})`);
      const end = names.indexOf(0, offset);
      if (end === -1) throw new RpfFormatError(`имя по смещению ${offset} не завершено нулём`);
      return names.toString('utf8', offset, end);
    };

    // 1. Разбор записей без построения дерева.
    const raw: RpfEntry[] = [];
    const childRange: { first: number; count: number }[] = [];
    for (let i = 0; i < header.entryCount; i++) {
      const at = i * ENTRY_SIZE;
      const marker = toc.readUInt32LE(at + 4);
      const base = { index: i, parent: null, path: '' };
      if (marker === DIRECTORY_MARKER) {
        raw.push({ ...base, kind: 'directory', name: nameAt(toc.readUInt32LE(at)), children: [] });
        childRange.push({ first: toc.readUInt32LE(at + 8), count: toc.readUInt32LE(at + 12) });
        continue;
      }
      childRange.push({ first: 0, count: 0 });
      const name = nameAt(toc.readUInt16LE(at));
      const storedSize = readU24(toc, at + 2);
      const offsetField = readU24(toc, at + 5);
      if ((marker >>> 31) === 0) {
        const size = toc.readUInt32LE(at + 8);
        const compressed = storedSize > 0;
        const length = compressed ? storedSize : size;
        const offset = offsetField * BLOCK_SIZE;
        if (offset + length > source.size) throw new RpfFormatError(`данные «${name}» выходят за пределы архива`);
        raw.push({
          ...base, kind: 'binary', name, offset, storedSize: length, size, compressed,
          encrypted: toc.readUInt32LE(at + 12) !== 0,
        });
      } else {
        const offset = (offsetField & 0x7fffff) * BLOCK_SIZE;
        if (storedSize === MAX_U24) {
          throw new RpfUnsupportedError(`ресурс «${name}» больше 16 МБ (размер 0xFFFFFF): пока не поддерживается`);
        }
        if (storedSize < RSC7_HEADER_SIZE) throw new RpfFormatError(`ресурс «${name}» короче заголовка RSC7`);
        if (offset + storedSize > source.size) throw new RpfFormatError(`данные «${name}» выходят за пределы архива`);
        raw.push({
          ...base, kind: 'resource', name, offset, storedSize,
          systemFlags: toc.readUInt32LE(at + 8), graphicsFlags: toc.readUInt32LE(at + 12),
        });
      }
    }
    if (raw[0]?.kind !== 'directory') throw new RpfFormatError('первая запись должна быть корневым каталогом');

    // 2. Построение дерева: у каждой записи ровно один родитель, корень — без родителя.
    const hasParent = new Array<boolean>(raw.length).fill(false);
    for (let i = 0; i < raw.length; i++) {
      const dir = raw[i];
      const range = childRange[i];
      if (dir?.kind !== 'directory' || !range) continue;
      if (range.first + range.count > raw.length) throw new RpfFormatError(`каталог «${dir.name}» ссылается на записи вне таблицы`);
      for (let c = range.first; c < range.first + range.count; c++) {
        const child = raw[c];
        if (!child) throw new RpfFormatError('внутренняя ошибка индекса');
        if (c === 0) throw new RpfFormatError('корневой каталог не может быть дочерним');
        if (c === i) throw new RpfFormatError(`каталог «${dir.name}» ссылается сам на себя`);
        if (hasParent[c]) throw new RpfFormatError(`запись «${child.name}» указана как дочерняя дважды`);
        hasParent[c] = true;
        child.parent = dir;
        dir.children.push(child);
      }
    }

    // 3. Пути и проверка достижимости (ловит циклы, не связанные с корнем).
    const root = raw[0];
    const seen = new Set<number>([0]);
    const queue: RpfDirectory[] = [root];
    while (queue.length > 0) {
      const dir = queue.shift();
      if (!dir) break;
      for (const child of dir.children) {
        child.path = dir.path ? `${dir.path}/${child.name}` : child.name;
        seen.add(child.index);
        if (child.kind === 'directory') queue.push(child);
      }
    }
    if (seen.size !== raw.length) throw new RpfFormatError('в таблице есть записи, недостижимые из корня (цикл или «осиротевшие»)');

    return new RpfArchive(source, header, raw);
  }

  /** Найти запись по пути; регистр и вид слэшей не важны. */
  get(path: string): RpfEntry | undefined {
    return this.lookup.get(normalizePath(path));
  }

  /** Все файлы (без каталогов). */
  files(): RpfFile[] {
    return this.entries.filter((e): e is RpfFile => e.kind !== 'directory');
  }

  /** Байты ровно в том виде, как они лежат в архиве. */
  readStored(target: RpfFile | string): Buffer {
    const entry = this.resolveFile(target);
    return this.source.read(entry.offset, entry.storedSize);
  }

  /** Содержимое файла: для бинарных — распакованное, для ресурсов — распакованная полезная нагрузка. */
  readFile(target: RpfFile | string, options: ReadOptions = {}): Buffer {
    const entry = this.resolveFile(target);
    if (entry.kind === 'resource') return this.readResource(entry, options).data;
    if (entry.encrypted) throw new RpfUnsupportedError(`файл «${entry.path}» зашифрован: не поддерживается`);
    const stored = this.source.read(entry.offset, entry.storedSize);
    if (!entry.compressed) return stored;
    return RpfArchive.inflate(stored, entry.size, entry.path, entry.size);
  }

  readResource(target: RpfResourceFile | string, options: ReadOptions = {}): ResourceData {
    const entry = this.resolveFile(target);
    if (entry.kind !== 'resource') throw new RpfFormatError(`«${entry.path}» не ресурс`);
    const stored = this.source.read(entry.offset, entry.storedSize);
    if (stored.readUInt32LE(0) !== RSC7_MAGIC) throw new RpfFormatError(`у «${entry.path}» нет заголовка RSC7`);
    const limit = options.maxSize ?? DEFAULT_MAX_RESOURCE;
    const data = RpfArchive.inflate(stored.subarray(RSC7_HEADER_SIZE), null, entry.path, limit);
    return {
      version: stored.readUInt32LE(4),
      systemFlags: stored.readUInt32LE(8),
      graphicsFlags: stored.readUInt32LE(12),
      data,
    };
  }

  /** Прочитать и распаковать каждый файл; ничего не бросает, собирает ошибки в отчёт. */
  verify(): VerifyReport {
    const errors: { path: string; message: string }[] = [];
    let checked = 0;
    for (const file of this.files()) {
      checked++;
      try {
        this.readFile(file);
      } catch (error) {
        errors.push({ path: file.path, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { ok: errors.length === 0, checked, errors };
  }

  close(): void {
    this.source.close();
  }

  private resolveFile(target: RpfFile | string): RpfFile {
    const entry = typeof target === 'string' ? this.get(target) : target;
    if (!entry) throw new RpfFormatError(`запись не найдена: ${String(target)}`);
    if (entry.kind === 'directory') throw new RpfFormatError(`«${entry.path}» — каталог, а не файл`);
    return entry;
  }

  private static inflate(data: Buffer, expected: number | null, path: string, limit: number): Buffer {
    let out: Buffer;
    try {
      out = inflateRawSync(data, { maxOutputLength: Math.max(1, limit) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new RpfFormatError(`не удалось распаковать «${path}»: ${reason}`);
    }
    if (expected !== null && out.length !== expected) {
      throw new RpfFormatError(`«${path}»: после распаковки ${out.length} байт, ожидалось ${expected}`);
    }
    return out;
  }
}
