import type { RawPost } from '@xdao/shared';

/** A word X always has fresh posts with: an empty page for it means that the search itself is closed. */
const CONTROL_QUERY = 'news';

/** X shows this account no search results at all, whatever is asked. */
export class SearchClosed extends Error {
  constructor() {
    super('X не показывает этому аккаунту результаты поиска');
  }
}

/**
 * One search on X. X says "No results" both when nobody wrote about a person and when it has closed the
 * search for the account, so an empty answer is believed only after a search that cannot be empty.
 */
export async function trustedSearch(search: (query: string) => Promise<RawPost[]>, query: string): Promise<RawPost[]> {
  const posts = await search(query);
  if (posts.length === 0 && (await search(CONTROL_QUERY)).length === 0) throw new SearchClosed();
  return posts;
}
