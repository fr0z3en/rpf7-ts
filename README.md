# rpf7-ts

Read and write **unencrypted RPF7 archives** (the `dlc.rpf` packs used by GTA V / RAGE:MP servers) in TypeScript.
Zero runtime dependencies, Node.js ≥ 22.18. Русская версия ниже.

> **Status: v0.1, experimental.** See [what is and is not verified](#status).

```ts
import { RpfArchive, RpfBuilder } from 'rpf7-ts';

// read
const rpf = RpfArchive.open('dlc.rpf');
for (const file of rpf.files()) console.log(file.path, file.kind);
const bytes = rpf.readFile('x64/levels/mycity/readme.txt'); // case-insensitive path
rpf.close();

// write (atomic: temp file + fsync + rename)
new RpfBuilder()
  .addFile('data/info.txt', Buffer.from('hello'))
  .addResource('models/car.yft', { version: 162, systemFlags: 0x1, graphicsFlags: 0x2, data: payload })
  .writeFile('dlc.rpf');
```

CLI: `rpf7 ls | verify | extract | create` (see `rpf7` without arguments).

## Features
- Reads archives **from disk on demand** (the whole archive is never loaded into memory).
- Binary files (stored or deflate-compressed), resource files (RSC7 header + deflate), nested directories and nested `.rpf`.
- Defensive parser: bounds checks, cycle and double-parent detection, decompression size limits (zip-bomb protection). Every failure is an `RpfError` subclass.
- Safe writer: layout is planned first, the file is written to a temporary file next to the target, `fsync`ed and then renamed. A crash never leaves a half-written archive in place of a good one.
- Safe extraction: names from archives are treated as untrusted (`..`, absolute paths, `:` and control characters are rejected).

## Status
**Verified**
- The 16-byte header layout against all **179 retail GTA V archives** (magic, entry count, names length, encryption flag; every header is consistent with the file size).
- Reader against archives assembled **byte-by-byte independently of this library** (see `test/spec.test.ts`).
- Round-trips, alignment invariants, corruption handling, and 3000 randomized corruptions (fuzzing) that must only ever raise `RpfError`.

**Not verified yet — help wanted**
- Reading unencrypted archives produced by other tools (OpenIV, CodeWalker, other builders). **If you have `dlc.rpf` samples you may share, please open an issue.**
- Loading archives written by this library **in the game / on a RAGE:MP server**. Entry ordering and a few layout details are taken from the community description of the format and may need adjustment.

**Out of scope / unsupported**
- **Encrypted archives (AES / NG).** This project does not contain, extract or distribute Rockstar keys or game data; encrypted archives raise `RpfUnsupportedError`.
- Resource entries ≥ 16 MB stored size (`0xFFFFFF`), per-file encryption, in-place editing of existing archives.

## Limits of the format (enforced with `RpfLimitError`)
24-bit stored sizes (< 16 MB compressed per file; larger files are stored uncompressed), 16-bit name offsets for files, archive size ≤ 8 GiB (binary) / 4 GiB (resource offsets).

See [docs/FORMAT.md](docs/FORMAT.md) for the layout and the assumptions this implementation makes.

## Development
```sh
npm ci
npm run typecheck && npm test && npm run build
```

## License
MIT. Not affiliated with Rockstar Games. "GTA" and "RAGE" are trademarks of their owners.

---

# rpf7-ts (по-русски)

Чтение и запись **нешифрованных RPF7-архивов** (паки `dlc.rpf` для серверов GTA V / RAGE:MP) на TypeScript. Без зависимостей, Node.js ≥ 22.18.

> **Статус: v0.1, экспериментальный.** Что проверено и что нет, смотри в разделе «Status» выше.

- Архив читается **с диска по мере надобности**, целиком в память не грузится.
- Парсер защищён: проверка границ, циклов, двойных родителей, лимит распаковки (защита от zip-бомб). Любая ошибка наследуется от `RpfError`.
- Запись атомарная: временный файл рядом, `fsync`, переименование. Сбой не заменит рабочий архив половиной.
- Имена из архива считаются недоверенными при распаковке.
- **Зашифрованные архивы (AES/NG) не поддерживаются**: проект не содержит и не распространяет ключи и данные игры.
- **Нужны образцы:** если у тебя есть нешифрованные `dlc.rpf` (можно свои), которыми можно поделиться, открой issue, это главный способ проверить библиотеку на настоящих данных.
