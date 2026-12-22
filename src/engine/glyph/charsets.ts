/** Built-in character sets. Order is irrelevant when `sortByDensity` is on (default). */
export const CHARSETS: Record<string, { label: string; chars: string }> = {
  classic: { label: 'Classic', chars: ' .:-=+*#%@' },
  dense: { label: 'Dense (70)', chars: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$" },
  blocks: { label: 'Shade blocks', chars: ' ░▒▓█' },
  geometric: { label: 'Geometric', chars: ' ·∙•●' },
  circles: { label: 'Circles', chars: ' .·oO0@' },
  stipple: { label: 'Stipple', chars: ' .·:∴∷⁘⁙' },
  binary: { label: 'Binary', chars: ' 01' },
  hex: { label: 'Hex', chars: ' 0123456789ABCDEF' },
  math: { label: 'Math', chars: ' ·-+×=≠≡∑∫' },
  lines: { label: 'Lines', chars: ' -=≡' },
  slashes: { label: 'Slashes', chars: ' ./\\|X' },
  chevrons: { label: 'Chevrons', chars: ' ·›>»' },
  rain: { label: 'Rain', chars: " .,'|!" },
  custom: { label: 'Custom…', chars: '' },
};

/** Glyphs used for structural edges: index 0..3 = horizontal, rising, vertical, falling. */
export const EDGE_CHARS = ['-', '/', '|', '\\'] as const;

/** Unique code points of a string, preserving order (handles astral characters). */
export function uniqueChars(s: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const ch of Array.from(s)) {
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(ch);
    }
  }
  return out;
}

/** Resolve the glyph list of a charset id (custom uses the user string, falls back to classic). */
export function resolveCharset(id: string, custom: string): string[] {
  if (id === 'custom') {
    const c = uniqueChars(custom).slice(0, 96);
    if (c.length >= 2) return c;
    return uniqueChars(CHARSETS.classic.chars);
  }
  return uniqueChars((CHARSETS[id] ?? CHARSETS.classic).chars);
}

/** Sort glyphs by measured coverage (stable). */
export function sortByCoverage(chars: string[], coverage: (ch: string) => number): string[] {
  return chars
    .map((ch, i) => ({ ch, i, c: coverage(ch) }))
    .sort((a, b) => a.c - b.c || a.i - b.i)
    .map((e) => e.ch);
}
