// Архив собран вручную по описанию формата, независимо от RpfBuilder.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RpfArchive } from '../src/index.ts';
import { binEntry, dirEntry, rawArchive, resEntry, rsc7 } from './helpers.ts';

test('читает архив, собранный вручную по спецификации', () => {
  const payload = Buffer.from('resource-payload-resource-payload');
  const resource = rsc7(13, 0x11111111, 0x22222222, payload);
  // таблица имён: "" @0, "a.txt" @1, "m.ydr" @7
  const archive = rawArchive({
    names: '\0a.txt\0m.ydr\0',
    entries: [
      dirEntry(0, 1, 2),
      binEntry(1, 0, 1, 5), // "hello" без сжатия, блок 1
      resEntry(7, resource.length, 2, 0x11111111, 0x22222222), // ресурс, блок 2
    ],
    blocks: { 1: Buffer.from('hello'), 2: resource },
  });
  const rpf = RpfArchive.fromBuffer(archive);
  assert.equal(rpf.header.entryCount, 3);
  assert.equal(rpf.root.children.length, 2);
  assert.equal(rpf.readFile('a.txt').toString(), 'hello');
  assert.equal(rpf.readFile('A.TXT').toString(), 'hello', 'поиск без учёта регистра');
  const res = rpf.readResource('m.ydr');
  assert.equal(res.version, 13);
  assert.equal(res.systemFlags, 0x11111111);
  assert.equal(res.graphicsFlags, 0x22222222);
  assert.equal(res.data.toString(), payload.toString());
  assert.deepEqual(rpf.verify(), { ok: true, checked: 2, errors: [] });
});

test('вложенные каталоги и пути', () => {
  // root -> dir "x" -> dir "y" -> file "f.bin"
  const archive = rawArchive({
    names: '\0x\0y\0f.bin\0',
    entries: [dirEntry(0, 1, 1), dirEntry(1, 2, 1), dirEntry(3, 3, 1), binEntry(5, 0, 1, 3)],
    blocks: { 1: Buffer.from('abc') },
  });
  const rpf = RpfArchive.fromBuffer(archive);
  assert.equal(rpf.get('x/y/f.bin')?.path, 'x/y/f.bin');
  assert.equal(rpf.get('X\\Y\\F.BIN')?.index, 3);
  assert.equal(rpf.readFile('x/y/f.bin').toString(), 'abc');
});
