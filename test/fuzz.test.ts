import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RpfArchive, RpfBuilder, RpfError } from '../src/index.ts';

/** Детерминированный генератор (mulberry32), чтобы падение можно было воспроизвести. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('фаззинг: на любой порче библиотека бросает только RpfError и не зависает', () => {
  const base = new RpfBuilder()
    .addFile('a/one.txt', Buffer.from('hello world '.repeat(200)))
    .addFile('a/b/two.bin', Buffer.alloc(3000, 7))
    .addResource('m/car.yft', { version: 1, systemFlags: 2, graphicsFlags: 3, data: Buffer.from('mesh'.repeat(500)) })
    .build();
  const rand = rng(20261211);
  const started = Date.now();
  let opened = 0;
  for (let i = 0; i < 3000; i++) {
    const mutated = Buffer.from(base);
    const flips = 1 + Math.floor(rand() * 8);
    // порча сосредоточена в заголовке и таблицах, где парсер уязвимее всего, но иногда и в данных
    for (let k = 0; k < flips; k++) {
      const at = rand() < 0.7 ? Math.floor(rand() * 256) : Math.floor(rand() * mutated.length);
      mutated[at] = Math.floor(rand() * 256);
    }
    const input = rand() < 0.1 ? mutated.subarray(0, Math.floor(rand() * mutated.length)) : mutated;
    try {
      const rpf = RpfArchive.fromBuffer(input);
      opened++;
      rpf.verify(); // не бросает, но обязан отработать
      for (const f of rpf.files()) {
        try { rpf.readStored(f); } catch (e) { assert.ok(e instanceof RpfError, `неожиданная ошибка: ${String(e)}`); }
      }
    } catch (error) {
      assert.ok(error instanceof RpfError, `итерация ${i}: неожиданная ошибка ${String(error)}`);
    }
  }
  assert.ok(Date.now() - started < 20_000, 'фаззинг не должен занимать десятки секунд (признак зависания)');
  assert.ok(opened > 0, 'часть порчи не ломает архив, иначе тест ничего не проверяет');
});
