import { useState } from 'react';

/** A choice this browser remembers. Where storage is closed (a private window), it lasts until the page is closed. */
export function useKept(key: string, initial: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(`xdao:${key}`) ?? initial;
    } catch {
      return initial;
    }
  });
  const keep = (next: string) => {
    setValue(next);
    try {
      localStorage.setItem(`xdao:${key}`, next);
    } catch {
      // Not kept, still used.
    }
  };
  return [value, keep];
}
