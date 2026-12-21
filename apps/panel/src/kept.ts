import { useState } from 'react';

const typed = new Map<string, string>();
const readTyped = (key: string): string | null => {
  try {
    return sessionStorage.getItem(`xdao:typed:${key}`) ?? typed.get(key) ?? null;
  } catch {
    return typed.get(key) ?? null;
  }
};

/** Leaves something typed in one place for another to find, as if it had been typed there. */
export function leaveTyped(key: string, value: (now: string | null) => string): void {
  const next = value(readTyped(key));
  typed.set(key, next);
  try {
    sessionStorage.setItem(`xdao:typed:${key}`, next);
  } catch {
    // Kept in memory only.
  }
}

/** Forgets what was typed there. A part that shows it reads it again when it is drawn anew. */
export function forgetTyped(key: string): void {
  typed.delete(key);
  try {
    sessionStorage.removeItem(`xdao:typed:${key}`);
  } catch {
    // Was in memory only.
  }
}

/**
 * A text being typed and not saved yet; null when nothing is being typed. It outlives going to another card and back,
 * a part of the panel drawn anew and a reload of the page: a paragraph written by hand is not lost to an arrow key.
 */
export function useTyped(key: string): [string | null, (value: string | null) => void] {
  const [held, setHeld] = useState(() => ({ key, value: readTyped(key) }));
  const value = held.key === key ? held.value : readTyped(key);
  const keep = (next: string | null) => {
    setHeld({ key, value: next });
    if (next === null) typed.delete(key);
    else typed.set(key, next);
    try {
      if (next === null) sessionStorage.removeItem(`xdao:typed:${key}`);
      else sessionStorage.setItem(`xdao:typed:${key}`, next);
    } catch {
      // Kept in memory only.
    }
  };
  return [value, keep];
}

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
