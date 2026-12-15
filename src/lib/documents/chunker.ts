export interface TextChunk {
  index: number;
  content: string;
}

/**
 * Splits text into overlapping chunks while respecting paragraph/sentence boundaries where possible.
 */
export function chunkText(
  rawText: string,
  maxChars = 1000,
  overlapChars = 150
): TextChunk[] {
  const normalized = rawText.replace(/\n{3,}/g, "\n\n").trim();
  if (!normalized) return [];

  if (normalized.length <= maxChars) {
    return [{ index: 0, content: normalized }];
  }

  const chunks: TextChunk[] = [];
  let start = 0;
  let index = 0;

  while (start < normalized.length) {
    let end = Math.min(start + maxChars, normalized.length);

    if (end < normalized.length) {
      const slice = normalized.slice(start, end);
      const lastPara = slice.lastIndexOf("\n\n");
      const lastPeriod = slice.lastIndexOf(". ");
      const lastSpace = slice.lastIndexOf(" ");

      if (lastPara > maxChars * 0.5) {
        end = start + lastPara;
      } else if (lastPeriod > maxChars * 0.5) {
        end = start + lastPeriod + 1;
      } else if (lastSpace > maxChars * 0.5) {
        end = start + lastSpace;
      }
    }

    const content = normalized.slice(start, end).trim();
    if (content.length > 0) {
      chunks.push({ index, content });
      index += 1;
    }

    if (end >= normalized.length) break;
    const nextStart = Math.max(end - overlapChars, start + 1);
    start = nextStart;
  }

  return chunks;
}
