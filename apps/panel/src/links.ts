/** X's own search by the hero's name, for the person at the screen. The last month is what matters: an old post does not spoil a new one. */
export function searchOnX(name: string): string {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  return `https://x.com/search?${new URLSearchParams({ q: `"${name}" since:${since}`, f: 'top' })}`;
}

/** X's own "new post" window with the text already in it. The clip is attached and the post is sent by the person. */
export const composeOnX = (text: string) => `https://x.com/intent/post?${new URLSearchParams({ text })}`;
