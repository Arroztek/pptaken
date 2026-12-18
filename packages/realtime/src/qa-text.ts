// SPDX-License-Identifier: Apache-2.0
// Display helper for untrusted audience text (ADR-027): a very long word with no spaces would stretch its box and
// break the layout. `softBreaks` adds invisible soft hyphens (U+00AD) inside such words, so the browser may break
// them and shows a hyphen at the break. Only for drawing: store, send and copy the original text.

const SOFT_HYPHEN = "\u00ad";
/** A word longer than this gets break points; the chunks are this long. Short enough for a narrow phone. */
export const QA_WORD_CHUNK = 10;

export function softBreaks(text: string, chunk = QA_WORD_CHUNK): string {
  return text.replace(/\S+/gu, (word) => {
    const letters = Array.from(word);
    if (letters.length <= chunk + 2) return word;
    let out = "";
    for (let i = 0; i < letters.length; i += chunk) {
      // Never leave a lone letter or two on the last line.
      const rest = letters.length - i;
      const take = rest <= chunk + 2 ? rest : chunk;
      out += (i > 0 ? SOFT_HYPHEN : "") + letters.slice(i, i + take).join("");
      i += take - chunk;
    }
    return out;
  });
}
