// Tiny 5px-tall bitmap font used for all LCD text (marquee, kbps, playlist time).
// Each glyph is 5 rows; '#' = lit pixel. Width is the row length.
const G = {
  'A': ['.#.', '#.#', '###', '#.#', '#.#'],
  'B': ['##.', '#.#', '##.', '#.#', '##.'],
  'C': ['.##', '#..', '#..', '#..', '.##'],
  'D': ['##.', '#.#', '#.#', '#.#', '##.'],
  'E': ['###', '#..', '##.', '#..', '###'],
  'F': ['###', '#..', '##.', '#..', '#..'],
  'G': ['.##', '#..', '#.#', '#.#', '.##'],
  'H': ['#.#', '#.#', '###', '#.#', '#.#'],
  'I': ['###', '.#.', '.#.', '.#.', '###'],
  'J': ['..#', '..#', '..#', '#.#', '.#.'],
  'K': ['#.#', '#.#', '##.', '#.#', '#.#'],
  'L': ['#..', '#..', '#..', '#..', '###'],
  'M': ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  'N': ['#..#', '##.#', '#.##', '#..#', '#..#'],
  'O': ['.#.', '#.#', '#.#', '#.#', '.#.'],
  'P': ['##.', '#.#', '##.', '#..', '#..'],
  'Q': ['.#.', '#.#', '#.#', '#.#', '.##'],
  'R': ['##.', '#.#', '##.', '#.#', '#.#'],
  'S': ['.##', '#..', '.#.', '..#', '##.'],
  'T': ['###', '.#.', '.#.', '.#.', '.#.'],
  'U': ['#.#', '#.#', '#.#', '#.#', '###'],
  'V': ['#.#', '#.#', '#.#', '#.#', '.#.'],
  'W': ['#...#', '#...#', '#.#.#', '##.##', '#...#'],
  'X': ['#.#', '#.#', '.#.', '#.#', '#.#'],
  'Y': ['#.#', '#.#', '.#.', '.#.', '.#.'],
  'Z': ['###', '..#', '.#.', '#..', '###'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['##.', '..#', '.#.', '#..', '###'],
  '3': ['##.', '..#', '.#.', '..#', '##.'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '##.', '..#', '##.'],
  '6': ['.##', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '##.'],
  ' ': ['..', '..', '..', '..', '..'],
  '.': ['.', '.', '.', '.', '#'],
  ',': ['.', '.', '.', '#', '#'],
  ':': ['.', '#', '.', '#', '.'],
  ';': ['.', '#', '.', '#', '#'],
  "'": ['#', '#', '.', '.', '.'],
  '"': ['#.#', '#.#', '...', '...', '...'],
  '!': ['#', '#', '#', '.', '#'],
  '?': ['##.', '..#', '.#.', '...', '.#.'],
  '-': ['...', '...', '###', '...', '...'],
  '_': ['...', '...', '...', '...', '###'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '=': ['...', '###', '...', '###', '...'],
  '(': ['.#', '#.', '#.', '#.', '.#'],
  ')': ['#.', '.#', '.#', '.#', '#.'],
  '[': ['##', '#.', '#.', '#.', '##'],
  ']': ['##', '.#', '.#', '.#', '##'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  '\\': ['#..', '#..', '.#.', '..#', '..#'],
  '&': ['.#.', '#.#', '.#.', '#.#', '.##'],
  '#': ['#.#', '###', '#.#', '###', '#.#'],
  '*': ['...', '#.#', '.#.', '#.#', '...'],
  '%': ['#.#', '..#', '.#.', '#..', '#.#'],
  '$': ['.##', '##.', '.#.', '.##', '##.'],
  '@': ['###', '#.#', '#.#', '#..', '.##'],
  '<': ['..#', '.#.', '#..', '.#.', '..#'],
  '>': ['#..', '.#.', '..#', '.#.', '#..'],
  '~': ['....', '.#.#', '#.#.', '....', '....'],
  '^': ['.#.', '#.#', '...', '...', '...'],
  '|': ['#', '#', '#', '#', '#'],
};

export const GLYPH_H = 5;

/** Normalise text so as many characters as possible map to known glyphs. */
export function normalise(text) {
  return String(text)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .toUpperCase();
}

export function hasGlyph(ch) { return Object.prototype.hasOwnProperty.call(G, ch); }

/**
 * Lay out text as a list of runs. Known characters become bitmap glyphs;
 * unknown ones (CJK, emoji…) become "fallback" runs drawn with fillText.
 */
export function layout(text, fallbackWidth) {
  const runs = [];
  let x = 0;
  for (const ch of normalise(text)) {
    if (hasGlyph(ch)) {
      runs.push({ type: 'glyph', ch, x });
      x += G[ch][0].length + 1;
    } else {
      const w = fallbackWidth ? fallbackWidth(ch) : 6;
      runs.push({ type: 'text', ch, x, w });
      x += w + 1;
    }
  }
  return { runs, width: x };
}

/** Draw a single glyph at logical (x, y) where 1 logical px = s device px. */
export function drawGlyph(ctx, ch, x, y, s) {
  const rows = G[ch];
  if (!rows) return;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '#') ctx.fillRect((x + c) * s, (y + r) * s, s, s);
    }
  }
}

/** Draw text; returns logical width. */
export function drawText(ctx, text, x, y, s, opts = {}) {
  const fbFont = `${7 * s}px "Segoe UI", "Noto Sans", sans-serif`;
  const measure = (ch) => {
    ctx.save(); ctx.font = fbFont;
    const w = Math.ceil(ctx.measureText(ch).width / s);
    ctx.restore();
    return Math.max(3, w);
  };
  const { runs, width } = opts.layout || layout(text, measure);
  for (const run of runs) {
    if (run.type === 'glyph') drawGlyph(ctx, run.ch, x + run.x, y, s);
    else {
      ctx.save();
      ctx.font = fbFont;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(run.ch, (x + run.x) * s, (y + GLYPH_H + 1) * s);
      ctx.restore();
    }
  }
  return width;
}

export function textWidth(text) {
  return layout(text).width;
}
