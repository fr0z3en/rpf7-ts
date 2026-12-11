/** Базовая ошибка библиотеки. Все исключения наследуются от неё, поэтому их легко отличить от багов. */
export class RpfError extends Error {
  code: string;
  constructor(message: string, code = 'RPF_ERROR') {
    super(message);
    this.name = 'RpfError';
    this.code = code;
  }
}

/** Файл не похож на корректный RPF7 или повреждён. */
export class RpfFormatError extends RpfError {
  constructor(message: string) {
    super(message, 'RPF_FORMAT');
    this.name = 'RpfFormatError';
  }
}

/** Архив корректен, но использует то, что библиотека сознательно не поддерживает (например, шифрование). */
export class RpfUnsupportedError extends RpfError {
  constructor(message: string) {
    super(message, 'RPF_UNSUPPORTED');
    this.name = 'RpfUnsupportedError';
  }
}

/** Данные не помещаются в ограничения формата (24-битные размеры, 16-битные смещения имён и т.п.). */
export class RpfLimitError extends RpfError {
  constructor(message: string) {
    super(message, 'RPF_LIMIT');
    this.name = 'RpfLimitError';
  }
}
