import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RpfArchive, RpfBuilder, RpfFormatError, RpfLimitError } from '../src/index.ts';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

test('сборка и чтение возвращают те же байты', () => {
  const big = randomBytes(3 * 1024 * 1024);
  const text = Buffer.from('lorem ipsum '.repeat(5000));
  const b = new RpfBuilder()
    .addFile('readme.txt', text)
    .addFile('data/random.bin', big)
    .addFile('data/deep/er/empty.bin', Buffer.alloc(0))
    .addFile('Data/Zeros.bin', Buffer.alloc(100_000), { compress: true })
    .addResource('models/car.yft', { version: 162, systemFlags: 0xdeadbeef, graphicsFlags: 0x0badf00d, data: Buffer.from('mesh '.repeat(3000)) });
  const rpf = RpfArchive.fromBuffer(b.build());
  assert.equal(sha(rpf.readFile('readme.txt')), sha(text));
  assert.equal(sha(rpf.readFile('data/random.bin')), sha(big));
  assert.equal(rpf.readFile('data/deep/er/empty.bin').length, 0);
  assert.equal(rpf.readFile('data/zeros.bin').length, 100_000);
  const res = rpf.readResource('models/car.yft');
  assert.equal(res.systemFlags, 0xdeadbeef);
  assert.equal(res.graphicsFlags, 0x0badf00d);
  assert.equal(res.data.toString(), 'mesh '.repeat(3000));
  assert.equal(rpf.verify().ok, true);
});

test('инварианты раскладки: выравнивание и порядок', () => {
  const buf = new RpfBuilder().addFile('b.txt', Buffer.from('b')).addFile('a/c.txt', Buffer.from('c')).addFile('A.txt', Buffer.from('a')).build();
  assert.equal(buf.length % 512, 0, 'весь архив кратен 512');
  const rpf = RpfArchive.fromBuffer(buf);
  assert.equal(rpf.header.namesLength % 16, 0, 'таблица имён кратна 16');
  const tocEnd = 16 + rpf.header.entryCount * 16 + rpf.header.namesLength;
  for (const f of rpf.files()) {
    assert.equal(f.offset % 512, 0, `${f.path}: смещение кратно 512`);
    assert.ok(f.offset >= tocEnd, `${f.path}: данные не пересекаются с таблицами`);
  }
  assert.deepEqual(rpf.root.children.map((c) => c.name), ['a', 'A.txt', 'b.txt']);
});

test('авто-сжатие: сжимаемое сжимается, случайное и вложенный .rpf нет', () => {
  const rpf = RpfArchive.fromBuffer(
    new RpfBuilder()
      .addFile('zeros.bin', Buffer.alloc(50_000))
      .addFile('noise.bin', randomBytes(50_000))
      .addFile('inner.rpf', Buffer.alloc(50_000))
      .build(),
  );
  const get = (p: string) => rpf.get(p) as Extract<ReturnType<typeof rpf.get>, { kind: 'binary' }>;
  assert.equal(get('zeros.bin').compressed, true);
  assert.ok(get('zeros.bin').storedSize < 1000);
  assert.equal(get('noise.bin').compressed, false);
  assert.equal(get('inner.rpf').compressed, false);
});

test('вложенный RPF внутри RPF читается', () => {
  const inner = new RpfBuilder().addFile('in.txt', Buffer.from('inner!')).build();
  const outer = RpfArchive.fromBuffer(new RpfBuilder().addFile('pack/dlc.rpf', inner).build());
  const nested = RpfArchive.fromBuffer(outer.readFile('pack/dlc.rpf'));
  assert.equal(nested.readFile('in.txt').toString(), 'inner!');
});

test('writeFile: атомарная запись, без временных файлов, перезапись', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpf7-'));
  try {
    const target = join(dir, 'dlc.rpf');
    new RpfBuilder().addFile('v1.txt', Buffer.from('one')).writeFile(target);
    const first = readFileSync(target);
    new RpfBuilder().addFile('v2.txt', Buffer.from('two')).writeFile(target);
    assert.notDeepEqual(readFileSync(target), first);
    assert.deepEqual(readdirSync(dir), ['dlc.rpf'], 'не осталось .partial');
    const rpf = RpfArchive.open(target);
    assert.equal(rpf.readFile('v2.txt').toString(), 'two');
    assert.equal(rpf.get('v1.txt'), undefined);
    rpf.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('writeFile при ошибке не трогает прежний файл и не оставляет мусор', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpf7-'));
  try {
    const target = join(dir, 'dlc.rpf');
    writeFileSync(target, 'ПРЕЖНЯЯ РАБОЧАЯ ВЕРСИЯ');
    // несуществующая подпапка: запись во временный файл невозможна
    assert.throws(() => new RpfBuilder().addFile('x', Buffer.from('x')).writeFile(join(dir, 'нет-такой', 'dlc.rpf')));
    assert.equal(readFileSync(target, 'utf8'), 'ПРЕЖНЯЯ РАБОЧАЯ ВЕРСИЯ');
    assert.deepEqual(readdirSync(dir), ['dlc.rpf']);
    assert.equal(existsSync(join(dir, 'нет-такой')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('FileSource читает архив с диска порциями', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpf7-'));
  try {
    const target = join(dir, 'a.rpf');
    const data = randomBytes(700_000);
    new RpfBuilder().addFile('big.bin', data).writeFile(target);
    const rpf = RpfArchive.open(target);
    assert.equal(sha(rpf.readFile('big.bin')), sha(data));
    rpf.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('сборщик отвергает плохие пути и дубликаты', () => {
  assert.throws(() => new RpfBuilder().addFile('../evil', Buffer.alloc(1)), RpfFormatError);
  assert.throws(() => new RpfBuilder().addFile('a/./b', Buffer.alloc(1)), RpfFormatError);
  assert.throws(() => new RpfBuilder().addFile('', Buffer.alloc(1)), RpfFormatError);
  const b = new RpfBuilder().addFile('a.txt', Buffer.alloc(1));
  assert.throws(() => b.addFile('A.TXT', Buffer.alloc(1)), RpfFormatError, 'регистр не различается');
  assert.throws(() => b.addFile('a.txt/inner', Buffer.alloc(1)), RpfFormatError, 'файл не может быть каталогом');
});

test('слишком большая таблица имён даёт RpfLimitError, а не битый архив', () => {
  const b = new RpfBuilder();
  for (let i = 0; i < 1500; i++) b.addFile(`${'x'.repeat(60)}-${i}.bin`, Buffer.alloc(1));
  assert.throws(() => b.build(), RpfLimitError);
});
