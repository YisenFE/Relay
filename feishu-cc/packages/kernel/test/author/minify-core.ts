// Domain logic shared by every design's minifier plugin, so plugin LOC counts only kernel glue.
// A toy: strips comments (keeping /*! license */ ones when asked) and collapses whitespace.
export interface MinifyOptions {
  readonly keepLicense?: boolean
}

export function minifyCode(code: string, o: MinifyOptions = {}): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (c) => (o.keepLicense && c.startsWith('/*!') ? c : ''))
    .replace(/(^|[^:'"])\/\/[^\n]*/g, '$1')
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join(';')
    .replace(/;;+/g, ';')
    .replace(/\s*([=+\-*/{}(),;:<>])\s*/g, '$1')
}
