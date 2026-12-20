import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PostDraft } from '@xdao/shared';

/** One post of a list at a time. When the one on the screen leaves the list, the next takes its place; not while it is held. */
export function usePager(posts: PostDraft[], held = false): { post: PostDraft | undefined; index: number; step: (by: 1 | -1) => void } {
  const [id, setId] = useState<number | null>(posts[0]?.hero.id ?? null);
  const [at, setAt] = useState(0);
  const found = posts.findIndex((p) => p.hero.id === id);
  const index = found >= 0 ? found : Math.max(0, Math.min(at, posts.length - 1));
  const last = useRef<PostDraft | undefined>(undefined);
  const post = held && found < 0 && last.current ? last.current : posts[index];
  last.current = post;
  useEffect(() => {
    setAt(index);
    if (post && post.hero.id !== id) setId(post.hero.id);
  }, [index, post, id]);
  return { post, index, step: (by) => posts.length > 0 && setId(posts[(index + by + posts.length) % posts.length]!.hero.id) };
}

export function PagerHead({ index, total, step, label, children }: { index: number; total: number; step: (by: 1 | -1) => void; label: string; children?: ReactNode }) {
  return (
    <div className="shoot-head">
      <button type="button" className="btn" aria-label="Предыдущий герой" disabled={total < 2} onClick={() => step(-1)}>
        ←
      </button>
      <button type="button" className="btn" aria-label="Следующий герой" disabled={total < 2} onClick={() => step(1)}>
        →
      </button>
      <span className="links-label">
        {index + 1} из {total} · {label}
      </span>
      {children}
    </div>
  );
}
