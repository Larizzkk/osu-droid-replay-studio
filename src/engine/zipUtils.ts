import { decompressSync, inflateSync, unzipSync } from 'fflate';

function readU16LE(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}

function readU32LE(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function findBytesSignature(haystack: Uint8Array, s0: number, s1: number, s2: number, s3: number, start: number, end: number): number {
  const limit = Math.min(haystack.length - 4, end);
  for (let i = Math.max(0, start); i <= limit; i++) {
    if (haystack[i] === s0 && haystack[i + 1] === s1 && haystack[i + 2] === s2 && haystack[i + 3] === s3) {
      return i;
    }
  }
  return -1;
}

function findLastEocdOffset(bytes: Uint8Array): number {
  const minPos = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      const commentLen = readU16LE(bytes, i + 20);
      if (i + 22 + commentLen <= bytes.length) {
        return i;
      }
    }
  }
  return -1;
}

function detectNonZipError(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return 'Пустой файл архива.';
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) {
    return 'Файл является архивом RAR. Перепакуйте его в стандартный ZIP (.osz / .osk).';
  }
  if (bytes.length >= 6 && bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf) {
    return 'Файл является архивом 7z. Перепакуйте его в стандартный ZIP (.osz / .osk).';
  }
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(256, bytes.length)))
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml')) {
    return 'Получена HTML-страница вместо ZIP-архива (ошибка зеркала или доступ ограничен).';
  }
  if (head.startsWith('{') && (head.includes('"error"') || head.includes('"message"') || head.includes('"status"'))) {
    return 'Зеркало вернуло JSON-ответ об ошибке вместо архива.';
  }
  return null;
}

function decodeEntryName(rawName: Uint8Array, isUtf8: boolean): string {
  try {
    return new TextDecoder(isUtf8 ? 'utf-8' : 'utf-8', { fatal: false }).decode(rawName);
  } catch {
    let s = '';
    for (let i = 0; i < rawName.length; i++) s += String.fromCharCode(rawName[i]);
    return s;
  }
}

/**
 * Fallback parser that walks Local File Headers (PK\x03\x04) directly when Central Directory
 * or EOCD metadata is slightly malformed, truncated, or rejected by strict ZIP parsers.
 */
function parseLocalHeadersFallback(bytes: Uint8Array): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  let cursor = 0;
  let recoveredCount = 0;

  while (cursor <= bytes.length - 30) {
    const sigPos = findBytesSignature(bytes, 0x50, 0x4b, 0x03, 0x04, cursor, bytes.length);
    if (sigPos < 0 || sigPos + 30 > bytes.length) break;

    const flags = readU16LE(bytes, sigPos + 6);
    const method = readU16LE(bytes, sigPos + 8);
    const compSize = readU32LE(bytes, sigPos + 18);
    const uncompSize = readU32LE(bytes, sigPos + 22);
    const fnLen = readU16LE(bytes, sigPos + 26);
    const exLen = readU16LE(bytes, sigPos + 28);
    const nameStart = sigPos + 30;
    const dataStart = nameStart + fnLen + exLen;

    if (dataStart > bytes.length) break;
    const name = decodeEntryName(bytes.subarray(nameStart, nameStart + fnLen), (flags & 0x800) !== 0);

    const hasDataDescriptor = (flags & 0x08) !== 0;
    let dataEnd = dataStart + compSize;

    if (hasDataDescriptor || (compSize === 0 && uncompSize === 0 && !name.endsWith('/'))) {
      // Scan ahead for next local header (PK\x03\x04), central dir (PK\x01\x02), or data descriptor (PK\x07\x08)
      let nextPos = bytes.length;
      for (let i = dataStart; i <= bytes.length - 4; i++) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b) {
          const b2 = bytes[i + 2];
          const b3 = bytes[i + 3];
          if ((b2 === 0x03 && b3 === 0x04) || (b2 === 0x01 && b3 === 0x02) || (b2 === 0x05 && b3 === 0x06)) {
            nextPos = i;
            break;
          }
          if (b2 === 0x07 && b3 === 0x08 && i + 16 <= bytes.length) {
            nextPos = i;
            break;
          }
        }
      }
      dataEnd = nextPos;
    }

    if (dataEnd > bytes.length) {
      dataEnd = bytes.length;
    }

    if (name && !name.endsWith('/') && (flags & 0x01) === 0) {
      const slice = bytes.subarray(dataStart, dataEnd);
      try {
        if (method === 0) {
          out[name] = slice.slice();
          recoveredCount++;
        } else if (method === 8) {
          const expected = uncompSize > 0 && uncompSize < 128 * 1024 * 1024 ? new Uint8Array(uncompSize) : undefined;
          out[name] = expected ? inflateSync(slice, { out: expected }) : inflateSync(slice);
          recoveredCount++;
        }
      } catch {
        // Retry without fixed output buffer if uncompSize header was inaccurate
        if (method === 8) {
          try {
            out[name] = inflateSync(slice);
            recoveredCount++;
          } catch {
            // Skip single damaged entry so remaining beatmap/skin files still load
          }
        }
      }
    }

    cursor = Math.max(sigPos + 30, dataEnd);
  }

  if (recoveredCount === 0) {
    throw new Error('Некорректный или повреждённый ZIP-архив (invalid zip data).');
  }
  return out;
}

/**
 * Resilient ZIP extractor that handles:
 * - Standard ZIP / .osz / .osk / .odr buffers via fflate unzipSync
 * - Leading/trailing padding bytes before PK\x03\x04 or after EOCD
 * - Malformed Central Directory / Data Descriptor archives via Local File Header fallback
 * - Clear diagnostics when server returned HTML/JSON/RAR instead of ZIP
 */
export function safeUnzipSync(rawBytes: Uint8Array): Record<string, Uint8Array> {
  const nonZip = detectNonZipError(rawBytes);
  if (nonZip) {
    throw new Error(nonZip);
  }

  // Ensure a clean, tightly-bounded view
  let candidate = rawBytes;
  const firstPk = findBytesSignature(candidate, 0x50, 0x4b, 0x03, 0x04, 0, Math.min(candidate.length, 65536));
  if (firstPk > 0) {
    candidate = candidate.subarray(firstPk);
  }

  const eocdPos = findLastEocdOffset(candidate);
  if (eocdPos >= 0) {
    const commentLen = readU16LE(candidate, eocdPos + 20);
    const exactEnd = eocdPos + 22 + commentLen;
    if (exactEnd < candidate.length) {
      candidate = candidate.subarray(0, exactEnd);
    }
  }

  try {
    return unzipSync(candidate);
  } catch (primaryErr) {
    // Fallback 1: try raw buffer untouched if trimming changed relative offsets
    if (candidate !== rawBytes) {
      try {
        return unzipSync(rawBytes);
      } catch {
        // Proceed to local header walker
      }
    }

    // Fallback 2: walk PK\x03\x04 Local File Headers directly
    try {
      return parseLocalHeadersFallback(candidate);
    } catch {
      const msg = primaryErr instanceof Error ? primaryErr.message : 'invalid zip data';
      throw new Error(`Ошибка распаковки архива: ${msg}`);
    }
  }
}

export function safeUnzlibOrInflate(bytes: Uint8Array): Uint8Array {
  try {
    return decompressSync(bytes);
  } catch {
    return inflateSync(bytes);
  }
}
