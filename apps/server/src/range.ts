/**
 * Reads an HTTP Range header for a file of `size` bytes.
 * Returns the stretch to send, null when the whole file is asked for (or the
 * header is not understood), or 'unsatisfiable' when the stretch lies outside the file.
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end = size - 1;
  if (m[1] === '') {
    // "-500": the last 500 bytes.
    const tail = Number(m[2]);
    if (tail === 0) return 'unsatisfiable';
    start = Math.max(0, size - tail);
  } else {
    start = Number(m[1]);
    if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'unsatisfiable';
  return { start, end };
}
