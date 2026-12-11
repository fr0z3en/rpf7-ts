#!/usr/bin/env node
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { RpfError } from './errors.ts';
import { RpfArchive, type RpfFile } from './reader.ts';
import { safeJoin } from './safe-path.ts';
import { RpfBuilder } from './writer.ts';

const USAGE = `rpf7 — работа с нешифрованными RPF7-архивами

  rpf7 ls <архив>                  список файлов
  rpf7 verify <архив>              прочитать и распаковать каждый файл, сообщить об ошибках
  rpf7 extract <архив> [-o папка] [--raw]
                                   распаковать всё (--raw: байты как в архиве, без распаковки)
  rpf7 create <выход.rpf> <папка>  собрать архив из папки (все файлы как обычные бинарные)
`;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = lstatSync(full);
    if (info.isSymbolicLink()) continue; // ссылки не следуем
    if (info.isDirectory()) out.push(...walk(full));
    else if (info.isFile()) out.push(full);
  }
  return out.sort();
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  switch (command) {
    case 'ls': {
      const archive = RpfArchive.open(rest[0] ?? '');
      try {
        for (const f of archive.files()) {
          const kind = f.kind === 'resource' ? 'res' : f.compressed ? 'bin+z' : 'bin';
          const size = f.kind === 'binary' ? f.size : f.storedSize;
          console.log(`${kind.padEnd(6)} ${String(size).padStart(12)}  ${f.path}`);
        }
      } finally { archive.close(); }
      return 0;
    }
    case 'verify': {
      const archive = RpfArchive.open(rest[0] ?? '');
      try {
        const report = archive.verify();
        for (const e of report.errors) console.error(`ОШИБКА ${e.path}: ${e.message}`);
        console.log(`проверено файлов: ${report.checked}, ошибок: ${report.errors.length}`);
        return report.ok ? 0 : 1;
      } finally { archive.close(); }
    }
    case 'extract': {
      const raw = rest.includes('--raw');
      const oIndex = rest.indexOf('-o');
      const outDir = oIndex >= 0 ? (rest[oIndex + 1] ?? '.') : '.';
      const archive = RpfArchive.open(rest[0] ?? '');
      try {
        let count = 0;
        for (const f of archive.files() as RpfFile[]) {
          const target = safeJoin(outDir, f.path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, raw ? archive.readStored(f) : archive.readFile(f));
          count++;
        }
        console.log(`распаковано файлов: ${count} → ${resolve(outDir)}`);
      } finally { archive.close(); }
      return 0;
    }
    case 'create': {
      const [out, dir] = rest;
      if (!out || !dir) { console.error(USAGE); return 2; }
      const builder = new RpfBuilder();
      for (const file of walk(dir)) builder.addFile(relative(dir, file), readFileSync(file));
      builder.writeFile(out);
      console.log(`собран архив ${out}`);
      return 0;
    }
    default:
      console.error(USAGE);
      return command ? 2 : 0;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof RpfError ? `ошибка: ${error.message}` : error);
  process.exitCode = 1;
}
