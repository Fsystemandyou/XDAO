/**
 * Finds the JSON value in a model's answer. Command-line agents answer in free
 * text, so the JSON may sit inside a code fence or between sentences.
 * Returns undefined when nothing parses.
 */
export function extractJson(answer: string): unknown {
  const text = answer.trim();
  const candidates: string[] = [text];

  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence?.[1]) candidates.push(fence[1].trim());

  // The widest {...} or [...] span, whichever opens first.
  const open = text.search(/[{[]/);
  if (open >= 0) {
    const close = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (close > open) candidates.push(text.slice(open, close + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}
