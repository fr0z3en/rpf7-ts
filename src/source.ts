import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { RpfFormatError } from './errors.ts';

/** Источник байт с произвольным доступом. Архив не загружается в память целиком. */
export interface Source {
  readonly size: number;
  read(offset: number, length: number): Buffer;
  close(): void;
}

export class BufferSource implements Source {
  size: number;
  private buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.size = buf.length;
  }
  read(offset: number, length: number): Buffer {
    if (offset < 0 || length < 0 || offset + length > this.size) {
      throw new RpfFormatError(`чтение за пределами данных: ${offset}+${length} > ${this.size}`);
    }
    return Buffer.from(this.buf.buffer, this.buf.byteOffset + offset, length);
  }
  close(): void {}
}

export class FileSource implements Source {
  size: number;
  private fd: number | null;
  constructor(path: string) {
    this.fd = openSync(path, 'r');
    this.size = fstatSync(this.fd).size;
  }
  read(offset: number, length: number): Buffer {
    if (this.fd === null) throw new RpfFormatError('источник уже закрыт');
    if (offset < 0 || length < 0 || offset + length > this.size) {
      throw new RpfFormatError(`чтение за пределами файла: ${offset}+${length} > ${this.size}`);
    }
    const out = Buffer.allocUnsafe(length);
    let done = 0;
    while (done < length) {
      const n = readSync(this.fd, out, done, length - done, offset + done);
      if (n === 0) throw new RpfFormatError('файл оборвался во время чтения (изменён другим процессом?)');
      done += n;
    }
    return out;
  }
  close(): void {
    if (this.fd !== null) {
      closeSync(this.fd);
      this.fd = null;
    }
  }
}
