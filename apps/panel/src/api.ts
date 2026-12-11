import {
  MINOR_BLOCK_REASON,
  demoFeed,
  parsePostUrl,
  validateSource,
  type CollectOverview,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type FeedResponse,
  type SourceKind,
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

/* ---------- collection: accounts and sources ---------- */

/** Sends an action and returns null on success or the server's message on refusal. */
async function act(url: string, body?: unknown): Promise<string | null> {
  const res = await fetch(url, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.ok ? null : readError(res);
}

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Demo mode keeps its own small state so the buttons do something. */
const demo: CollectOverview = {
  accounts: [
    {
      id: 1,
      handle: 'demo_agent_1',
      status: 'active',
      statusChangedAt: ago(26 * HOUR),
      lastSeenAt: ago(4 * 60_000),
      note: null,
      lastTask: { kind: 'read_source', status: 'done', startedAt: ago(5 * 60_000), postsFound: 38, error: null, target: '@setleaks' },
    },
    {
      id: 2,
      handle: 'demo_agent_2',
      status: 'limited',
      statusChangedAt: ago(2 * HOUR),
      lastSeenAt: ago(2 * HOUR),
      note: 'X показал проверку или ограничил аккаунт.',
      lastTask: { kind: 'remeasure', status: 'queued', startedAt: null, postsFound: null, error: null, target: 'перемер постов: 20' },
    },
    { id: 3, handle: 'demo_agent_3', status: 'logged_out', statusChangedAt: ago(50 * HOUR), lastSeenAt: null, note: null, lastTask: null },
  ],
  sources: [
    { id: 1, kind: 'account', value: 'setleaks', active: true, intervalMinutes: 30, lastPlannedAt: ago(5 * 60_000) },
    { id: 2, kind: 'account', value: 'dailyverdict', active: true, intervalMinutes: 30, lastPlannedAt: ago(21 * 60_000) },
    { id: 3, kind: 'search', value: 'paid less than co-star', active: false, intervalMinutes: 60, lastPlannedAt: null },
  ],
  queue: { queued: 4, running: 1, done24h: 212, failed24h: 3 },
  postsLast24h: 1840,
};

export async function fetchOverview(): Promise<CollectOverview> {
  if (isDemo) return structuredClone(demo);
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/collect`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as CollectOverview;
}

export async function addAccount(handle: string): Promise<string | null> {
  if (!isDemo) return act(`/api/niches/${encodeURIComponent(nicheSlug)}/accounts`, { handle });
  const checked = validateSource('account', handle);
  if (!checked.ok) return checked.error;
  if (demo.accounts.some((a) => a.handle.toLowerCase() === checked.value.toLowerCase())) return 'Такой аккаунт уже добавлен.';
  demo.accounts.push({
    id: demo.accounts.length + 1,
    handle: checked.value,
    status: 'logged_out',
    statusChangedAt: new Date().toISOString(),
    lastSeenAt: null,
    note: null,
    lastTask: null,
  });
  return null;
}

export async function setAccountPaused(id: number, paused: boolean): Promise<string | null> {
  if (!isDemo) return act(`/api/accounts/${id}/${paused ? 'pause' : 'resume'}`);
  const account = demo.accounts.find((a) => a.id === id);
  if (!account) return 'Аккаунт не найден.';
  if (!paused && account.status === 'logged_out') return 'Сначала войдите в аккаунт.';
  account.status = paused ? 'paused' : 'active';
  account.statusChangedAt = new Date().toISOString();
  if (!paused) account.note = null;
  return null;
}

export async function addSource(kind: SourceKind, value: string, intervalMinutes: number): Promise<string | null> {
  if (!isDemo) return act(`/api/niches/${encodeURIComponent(nicheSlug)}/sources`, { kind, value, intervalMinutes });
  const checked = validateSource(kind, value);
  if (!checked.ok) return checked.error;
  if (demo.sources.some((s) => s.kind === kind && s.value === checked.value)) return 'Такой источник уже есть.';
  demo.sources.push({ id: demo.sources.length + 1, kind, value: checked.value, active: true, intervalMinutes, lastPlannedAt: null });
  return null;
}

export async function setSourceActive(id: number, active: boolean): Promise<string | null> {
  if (!isDemo) return act(`/api/sources/${id}/active`, { active });
  const source = demo.sources.find((s) => s.id === id);
  if (!source) return 'Источник не найден.';
  source.active = active;
  return null;
}
