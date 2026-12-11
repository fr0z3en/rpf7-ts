import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { RpfError, safeJoin } from '../src/index.ts';

test('safeJoin пропускает обычные пути', () => {
  assert.equal(safeJoin('out', 'a/b/c.txt'), resolve('out', 'a', 'b', 'c.txt'));
});

test('safeJoin отвергает обход папок и опасные имена', () => {
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a//b', 'a/./b', 'C:/windows/x', 'a\\b', 'x:stream', 'a/\u0001b', '']) {
    assert.throws(() => safeJoin('out', bad), RpfError, bad);
  }
});
