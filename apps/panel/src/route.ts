import { useEffect, useState } from 'react';

/**
 * The place in the panel, kept in the address after "#": a refresh stays where it was, "back"
 * returns to the list, and a link to a post can be sent to a colleague.
 *   #/                 the feed          #/hit/<post>            one hit
 *   #/new              posts received  #/new/<post>            one of them
 *   #/old              the hits before the window ("вчера")  #/old/<post>  one of them
 *   #/threads          the threads       #/threads/14/46         hero 46 of thread 14
 *   #/posts            the posts         #/posts/46              the post about hero 46
 *   #/posts/check        one of its lists, see VIEWS in Posts.tsx
 *   #/videos            the videos being edited   #/videos/7   one of them
 *   #/ours              our accounts      #/ours/3               account 3 and its posts
 *   #/ours/3/works       what works on it   #/ours/3/<post>       one post and why it did as it did
 *   #/accounts, #/analytics
 */
export type Route = string[];

const read = (): Route => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const follow = () => setRoute(read());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  return route;
}

/** `replace`: leafing through neighbours must not fill the history, "back" goes to the list. `stay`: keep the scroll. */
export function go(route: (string | number)[], { replace = false, stay = false } = {}): void {
  const hash = `#/${route.join('/')}`;
  // The mark "this page came here by itself" stays on the place while its neighbours are leafed through.
  if (replace) window.history.replaceState(window.history.state, '', hash);
  else if (hash !== window.location.hash) window.history.pushState({ cameHere: true }, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  if (!stay) window.scrollTo(0, 0);
}

/**
 * Closes what was opened over a list. When the panel itself opened it, that is one step back, so the list is in the
 * history once and "back" leaves it at the first press. Opened by a link from outside, there is nothing behind it:
 * the list takes its place.
 */
export function leave(list: (string | number)[]): void {
  if ((window.history.state as { cameHere?: boolean } | null)?.cameHere) window.history.back();
  else go(list, { replace: true, stay: true });
}

/** A number from the address, or null: anything can be typed there. */
export const idOf = (part: string | undefined): number | null => (part && /^\d{1,9}$/.test(part) ? Number(part) : null);
