import {
  MINOR_BLOCK_REASON,
  demoFeed,
  parsePostUrl,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type FeedResponse,
} from '@xdao/shared';

/** Demo mode: the panel runs without a server and shows invented data. */
export const isDemo = import.meta.env.VITE_MOCK === '1';
export const nicheSlug = import.meta.env.VITE_NICHE ?? 'stories';

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // Not JSON: fall through to the status line.
  }
  return `Сервер ответил ${res.status}.`;
}

export async function fetchFeed(): Promise<FeedResponse> {
  if (isDemo) return demoFeed();
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/feed`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as FeedResponse;
}

export async function createThread(req: Omit<CreateThreadRequest, 'niche'>): Promise<CreateThreadResponse> {
  if (isDemo) return demoCreateThread(req);

  const res = await fetch('/api/threads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ niche: nicheSlug, ...req }),
  });
  // 422 still carries the list of rejected inputs.
  if (!res.ok && res.status !== 422) throw new Error(await readError(res));
  return (await res.json()) as CreateThreadResponse;
}

/** Mirrors the server's rules closely enough to try the flow without a database. */
function demoCreateThread(req: Omit<CreateThreadRequest, 'niche'>): CreateThreadResponse {
  const result: CreateThreadResponse = { threads: [], rejected: [] };
  let nextId = 1;

  if (req.postId) {
    const card = demoFeed().cards.find((c) => c.postId === req.postId);
    if (card && !card.canContinue) {
      result.rejected.push({ input: req.postId, reason: MINOR_BLOCK_REASON });
    } else {
      result.threads.push({ id: nextId++, sourcePostId: req.postId, sourceUrl: card?.url ?? null, status: 'queued' });
    }
  }
  for (const input of req.urls ?? []) {
    const parsed = parsePostUrl(input);
    if (!parsed) result.rejected.push({ input, reason: 'Это не ссылка на пост X.' });
    else result.threads.push({ id: nextId++, sourcePostId: null, sourceUrl: parsed.url, status: 'queued' });
  }
  return result;
}
