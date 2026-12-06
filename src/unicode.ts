/** UTF-16 budgets preserve complete Unicode scalar boundaries. */
export function unicodeSlice(value: string, start = 0, end = value.length): string {
  let first = Math.max(0, Math.min(value.length, Math.trunc(start)));
  let last = Math.max(first, Math.min(value.length, Math.trunc(end)));
  const low = (n: number) => n >= 0xdc00 && n <= 0xdfff;
  const high = (n: number) => n >= 0xd800 && n <= 0xdbff;
  if (first > 0 && low(value.charCodeAt(first)) && high(value.charCodeAt(first - 1))) first++;
  if (last > 0 && high(value.charCodeAt(last - 1)) && low(value.charCodeAt(last))) last--;
  return value.slice(first, Math.max(first, last));
}
