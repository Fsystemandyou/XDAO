import { useEffect, useState } from 'react';

/**
 * The place in the panel, kept in the address after "#": a refresh stays where it was, "back"
 * returns to the list, and a link to a post can be sent to a colleague.
 *   #/                 the feed          #/hit/<post>            one hit
 *   #/new              posts received  #/new/<post>            one of them
 *   #/threads          the threads       #/threads/14/46         hero 46 of thread 14
 *   #/posts            the posts         #/posts/46              the post about hero 46
 *   #/posts/check        one of its lists, see VIEWS in Posts.tsx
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
  if (replace) {
    window.history.replaceState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = hash;
  }
  if (!stay) window.scrollTo(0, 0);
}

/** A number from the address, or null: anything can be typed there. */
export const idOf = (part: string | undefined): number | null => (part && /^\d{1,9}$/.test(part) ? Number(part) : null);
