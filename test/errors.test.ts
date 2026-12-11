import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import { RpfArchive, RpfBuilder, RpfError, RpfFormatError, RpfLimitError, RpfUnsupportedError } from '../src/index.ts';
import { binEntry, dirEntry, rawArchive, resEntry, rsc7 } from './helpers.ts';

const valid = () => new RpfBuilder().addFile('a.txt', Buffer.from('hello')).build();

test('неверная сигнатура и обрезанный файл', () => {
  assert.throws(() => RpfArchive.fromBuffer(Buffer.from('это не архив, просто текст')), RpfFormatError);
  assert.throws(() => RpfArchive.fromBuffer(Buffer.alloc(8)), RpfFormatError);
  const buf = valid();
  assert.throws(() => RpfArchive.fromBuffer(buf.subarray(0, 40)), RpfFormatError, 'обрыв внутри таблицы');
});

test('зашифрованные архивы: понятная ошибка, а не мусор', () => {
  for (const [enc, name] of [[0x0fefffff, 'NG'], [0x0ffffff9, 'AES']] as const) {
    const buf = rawArchive({ entries: [dirEntry(0, 1, 0)], names: '\0', encryption: enc });
    assert.throws(() => RpfArchive.fromBuffer(buf), (e: unknown) => e instanceof RpfUnsupportedError && e.message.includes(name));
  }
});

test('битые таблицы дают RpfFormatError', () => {
  const cases: Record<string, Buffer> = {
    'ребёнок указан дважды': rawArchive({ names: '\0a\0', entries: [dirEntry(0, 1, 2), dirEntry(1, 2, 1), binEntry(1, 0, 1, 0)] }),
    'каталог ссылается на себя': rawArchive({ names: '\0a\0', entries: [dirEntry(0, 1, 1), dirEntry(1, 1, 1)] }),
    'цикл, недостижимый из корня': rawArchive({ names: '\0a\0b\0', entries: [dirEntry(0, 0, 0), dirEntry(1, 2, 1), dirEntry(3, 1, 1)] }),
    'дети за пределами таблицы': rawArchive({ names: '\0', entries: [dirEntry(0, 5, 3)] }),
    'корень не каталог': rawArchive({ names: '\0f\0', entries: [binEntry(1, 0, 1, 0)] }),
    'смещение имени вне таблицы': rawArchive({ names: '\0', entries: [dirEntry(0, 1, 1), binEntry(900, 0, 1, 0)] }),
    'имя без нулевого байта': rawArchive({ names: '\0abcdefghijklmnop', entries: [dirEntry(0, 1, 1), binEntry(1, 0, 1, 0)] }),
    'данные за концом архива': rawArchive({ names: '\0f\0', entries: [dirEntry(0, 1, 1), binEntry(1, 0, 1, 99_999)], blocks: { 1: Buffer.from('x') } }),
    'ресурс короче заголовка RSC7': rawArchive({ names: '\0f\0', entries: [dirEntry(0, 1, 1), resEntry(1, 4, 1, 0, 0)], blocks: { 1: Buffer.alloc(4) } }),
  };
  // 'имя без нулевого байта' — таблица ровно по границе, поэтому имя не завершено
  cases['имя без нулевого байта'] = rawArchive({ names: '\0abcdefghijklmno', entries: [dirEntry(0, 1, 1), binEntry(1, 0, 1, 0)] });
  for (const [name, buf] of Object.entries(cases)) {
    assert.throws(() => RpfArchive.fromBuffer(buf), RpfFormatError, name);
  }
});

test('ресурс > 16 МБ (0xFFFFFF) честно помечен неподдерживаемым', () => {
  const buf = rawArchive({ names: '\0big\0', entries: [dirEntry(0, 1, 1), resEntry(1, 0xffffff, 1, 0, 0)], blocks: { 1: Buffer.alloc(16) } });
  assert.throws(() => RpfArchive.fromBuffer(buf), RpfUnsupportedError);
});

test('файл, зашифрованный внутри открытого архива, не читается', () => {
  const buf = rawArchive({ names: '\0f\0', entries: [dirEntry(0, 1, 1), binEntry(1, 0, 1, 4, 1)], blocks: { 1: Buffer.from('abcd') } });
  const rpf = RpfArchive.fromBuffer(buf);
  assert.throws(() => rpf.readFile('f'), RpfUnsupportedError);
  assert.equal(rpf.verify().ok, false);
});

test('повреждённые данные: verify собирает ошибки, readFile бросает', () => {
  const good = deflateRawSync(Buffer.from('x'.repeat(100)));
  const broken = Buffer.from(good);
  broken[3] = (broken[3] ?? 0) ^ 0xff;
  const buf = rawArchive({
    names: '\0bad\0ok\0',
    entries: [dirEntry(0, 1, 2), binEntry(1, broken.length, 1, 100), binEntry(5, 0, 2, 2)],
    blocks: { 1: broken, 2: Buffer.from('ok') },
  });
  const rpf = RpfArchive.fromBuffer(buf);
  assert.throws(() => rpf.readFile('bad'), RpfFormatError);
  assert.equal(rpf.readFile('ok').toString(), 'ok');
  const report = rpf.verify();
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors.map((e) => e.path), ['bad']);
});

test('заявленный размер не совпал с фактическим', () => {
  const data = deflateRawSync(Buffer.from('y'.repeat(100)));
  const buf = rawArchive({ names: '\0f\0', entries: [dirEntry(0, 1, 1), binEntry(1, data.length, 1, 999)], blocks: { 1: data } });
  assert.throws(() => RpfArchive.fromBuffer(buf).readFile('f'), RpfFormatError);
});

test('защита от zip-бомбы: лимит на распакованный ресурс', () => {
  const bomb = rsc7(1, 0, 0, Buffer.alloc(5_000_000));
  const buf = rawArchive({ names: '\0r\0', entries: [dirEntry(0, 1, 1), resEntry(1, bomb.length, 1, 0, 0)], blocks: { 1: bomb } });
  const rpf = RpfArchive.fromBuffer(buf);
  assert.throws(() => rpf.readResource('r', { maxSize: 1_000_000 }), RpfFormatError);
  assert.equal(rpf.readResource('r').data.length, 5_000_000, 'с лимитом по умолчанию читается');
});

test('защита от раздутого заголовка', () => {
  const head = Buffer.alloc(16);
  head.writeUInt32LE(0x52504637, 0);
  head.writeUInt32LE(0x7fffffff, 4); // два миллиарда записей при файле в 16 байт
  head.writeUInt32LE(0x4e45504f, 12);
  assert.throws(() => RpfArchive.fromBuffer(head), RpfError);
});
