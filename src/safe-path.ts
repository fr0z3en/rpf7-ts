import { resolve, sep } from 'node:path';
import { RpfError } from './errors.ts';

/**
 * Безопасный путь внутри папки назначения. Имена из архива недоверенные:
 * запрещены «..», абсолютные пути, двоеточие (альтернативные потоки NTFS), обратные слэши и управляющие символы.
 */
export function safeJoin(outDir: string, entryPath: string): string {
  const parts = entryPath.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || /[\\/:\u0000-\u001f]/.test(part)) {
      throw new RpfError(`небезопасное имя в архиве: «${entryPath}»`, 'RPF_UNSAFE_PATH');
    }
  }
  const base = resolve(outDir);
  const target = resolve(base, ...parts);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new RpfError(`путь выходит за папку назначения: «${entryPath}»`, 'RPF_UNSAFE_PATH');
  }
  return target;
}
