import {
  collectorState,
  LEARN_NEEDS,
  MINOR_BLOCK_REASON,
  PLAIN_STYLE,
  demoFeed,
  demoFresh,
  parsePostUrl,
  validateSource,
  type Analytics,
  type ClipStyle,
  type CollectOverview,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type Dossier,
  type FeedResponse,
  type FeedSpan,
  type FreshCard,
  type FreshResponse,
  type OwnAccountResponse,
  type OwnAccountsResponse,
  type PostAnalysis,
  type PostsResponse,
  type RisingPost,
  type SourceKind,
  type StyleSettings,
  type ThreadCandidate,
  type ThreadDetail, type ThreadLog,
  type ThreadSummary,
  type EditLook,
  type VideoEdit,
  type VideosResponse, HelperState,
  type ParserMode,
  type ParserMore,
  type ParserPosts,
  type ParserSettings,
  type ParserResponse,
  type ParserState,
} from '@xdao/shared';

/** Demo mode: the panel runs without a server and shows invented data. */
export const isDemo = import.meta.env.VITE_MOCK === '1';
export const nicheSlug = import.meta.env.VITE_NICHE ?? 'stories';

/** Sent when the server says that the session is over: it forgets them all when it is restarted. */
export const SIGNED_OUT = 'xdao-signed-out';

/**
 * Every question of this file goes through here. With no server on the other end the browser says "Failed to fetch";
 * the panel says what has happened and that waiting is enough: the server is restarted for every update.
 */
const fetch: typeof window.fetch = (...args) =>
  window.fetch(...args).catch(() => {
    throw new Error('Сервер панели не отвечает. Если он перезапускается, это пройдёт за минуту, набранное остаётся на месте.');
  });

async function readError(res: Response): Promise<string> {
  if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT));
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // Not JSON: fall through to the status line.
  }
  return `Сервер ответил ${res.status}.`;
}

export async function fetchFeed(span: FeedSpan = 'today'): Promise<FeedResponse> {
  if (isDemo) return span === 'today' ? demoFeed() : { ...demoFeed(), span, total: 0, cards: [], categories: demoFeed().categories.map((c) => ({ ...c, count: 0 })) };
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/feed${span === 'today' ? '' : `?span=${span}`}`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as FeedResponse;
}

/** Posts received in the last day, whatever their views. */
export async function fetchFresh(): Promise<FreshResponse> {
  if (isDemo) return demoFresh();
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/fresh`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as FreshResponse;
}

/** One post, also when it has long left the feed. */
export async function fetchPost(postId: string): Promise<FreshCard> {
  if (isDemo) {
    const card = demoFresh().cards.find((c) => c.postId === postId);
    if (!card) throw new Error('Этого поста нет в панели.');
    return card;
  }
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/post/${encodeURIComponent(postId)}`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as FreshCard;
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

/* ---------- the team's own accounts ---------- */

export async function fetchOwnAccounts(): Promise<OwnAccountsResponse> {
  if (isDemo) return { accounts: [], readingOff: false, learned: { posts: 0, needed: LEARN_NEEDS, strong: [], weak: [], traits: [], causes: [] }, day: { from: new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString(), timeZone: 'UTC' } };
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/ours`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as OwnAccountsResponse;
}

/** Posts of ours that are taking off right now. */
export async function fetchRising(): Promise<RisingPost[]> {
  if (isDemo) return [];
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/rising`);
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { posts: RisingPost[] }).posts;
}

export async function fetchOwnAccount(id: number): Promise<OwnAccountResponse> {
  const res = await fetch(`/api/ours/${id}`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as OwnAccountResponse;
}

const noDemo = async () => 'В демо-режиме аккаунты не читаются.';
export const addOwnAccount = (handle: string) => (isDemo ? noDemo() : act(`/api/niches/${encodeURIComponent(nicheSlug)}/ours`, { handle }));
export const removeOwnAccount = (id: number) => (isDemo ? noDemo() : act(`/api/ours/${id}/remove`));
export const askAnalysis = (postId: string) => (isDemo ? noDemo() : act(`/api/own-posts/${postId}/analysis`));

/** Null: the post has not been analysed yet. */
export async function fetchAnalysis(postId: string): Promise<PostAnalysis | null> {
  const res = await fetch(`/api/own-posts/${postId}/analysis`);
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { analysis: PostAnalysis | null }).analysis;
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
  intake: {
    collector: collectorState([], { maxAgeDays: 3, minViews: 1000 }),
    files: [{ source: 'feed_result', receivedAt: ago(0.2 * HOUR), broken: null, posts: 35, created: 7, measured: 31, skipped: 0, filtered: 12, noPicture: 4, textCut: 2 }],
    fresh48h: 140,
    old48h: 31,
  },
  state: { dispatcher: true, backupAt: ago(9 * HOUR), offsiteAt: ago(9 * HOUR), offsiteOn: true, clipsWaiting: 0, recordOnly: false, canWatch: false, youtubeRestUntil: null, youtubeKey: false, ai: { answeredAt: ago(HOUR), failedSince: 0 } },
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

/* ---------- threads and their results ---------- */

const demoAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const demoNoCheck = { state: 'waiting' as const, checkedAt: null, posts: [] };

const demoNoWork: Pick<ThreadCandidate, 'recordOnly' | 'canWatch' | 'watching' | 'watchNote' | 'clipRestUntil' | 'videos' | 'remarks' | 'hasFacts' | 'checked' | 'canUndo' | 'job' | 'figures' | 'monthPosts' | 'elsewhere'> = { recordOnly: false, canWatch: false, watching: null, watchNote: null, clipRestUntil: null, videos: [], elsewhere: [], remarks: [], hasFacts: false, checked: true, canUndo: false, job: null, figures: { youtubeMax: null, xBest21d: null, wikiPerDay: null }, monthPosts: [] };

const demoThread: ThreadDetail = {
  searched: [],
  youtubeRestUntil: null,
  spentUsd: 0.61,
  id: 1,
  status: 'partial',
  mode: 'similar_plot',
  round: 3,
  error: null,
  sourcePostId: '1990000000000000002',
  sourceUrl: null,
  startedAt: ago(3 * HOUR),
  deadlineAt: ago(3 * HOUR - 40 * 60_000),
  finishedAt: ago(2.5 * HOUR),
  plot: { plot: 'звезде недоплатили', shockType: 'несправедливость и деньги', antagonist: 'студия', heroRole: 'актриса', mustHave: ['названа сумма или факт недоплаты', 'герой сам об этом говорил'] },
  candidates: [
    { id: 1, name: 'Mirela Stroud', story: 'В 2018 году узнала, что за пересъёмки получила в тысячу раз меньше партнёра, и рассказала об этом в интервью.', yearPublic: 2018, counterpart: 'киностудия', round: 1, period: '2015–2019', status: 'accepted', rejectReason: null, fame: 74, descriptor: 'Американская актриса', birthYear: 1980, imageUrl: null, hasWiki: true, nichePosts: 0, sources: [{ url: 'https://example.com/stroud-pay-gap', title: 'Stroud on the reshoot pay gap' }, { url: 'https://example.org/interview-stroud', title: null }], clipState: 'found', clipWaiting: false, clipNote: null, clip: { youtubeId: 'aaaaaaaaaaa', title: 'Demo interview (вымышленный ролик)', channel: 'Demo Channel', startS: 125, endS: 181, speaker: 'hero', quote: 'I found out I was paid a fraction', showsAction: null, seenNote: null, file: { clipId: 1, state: 'ready', note: null, retrying: false, bytes: 8_400_000, durationS: 56, width: 1280, height: 720, style: null, cleanWidth: 1280, cleanHeight: 720 } }, xCheck: { state: 'clear', checkedAt: demoAgo(0.4), posts: [{ url: 'https://x.com/demo_filmfacts/status/1990000000000000101', authorHandle: 'demo_filmfacts', text: 'Mirela Stroud on her new role and why she almost said no.', postedAt: demoAgo(90), views: 48_000, sameStory: false, own: false }] }, postText: 'She did the reshoots for less than 1% of what her co-star got.\n\nMirela Stroud found out from a newspaper. Then she said it on camera.', postedAt: null, ...demoNoWork, remarks: [{ phrase: 'from a newspaper', kind: 'unsure', note: 'В источниках сказано «от агента», а не из газеты.' }], figures: { youtubeMax: 4_100_000, xBest21d: 108_000, wikiPerDay: 848 }, monthPosts: [{ url: 'https://x.com/demo_setleaks/status/1990000000000000104', author: 'demo_setleaks', views: 864_000 }] },
    { id: 2, name: 'Tobias Renner', story: 'В 2011 году ушёл из сериала после отказа уравнять гонорар с коллегами.', yearPublic: 2011, counterpart: 'телеканал', round: 2, period: '2010–2014', status: 'accepted', rejectReason: null, fame: 61, descriptor: 'Британский актёр', birthYear: 1972, imageUrl: null, hasWiki: true, nichePosts: 2, sources: [{ url: 'https://example.com/renner-exit', title: 'Why Renner left' }, { url: 'https://example.net/renner-salary', title: 'Salary dispute' }], clipState: 'none', clipWaiting: false, clipNote: 'Подходящего ролика не нашлось.', clip: null, xCheck: { state: 'found', checkedAt: demoAgo(1.5), posts: [{ url: 'https://x.com/demo_setleaks/status/1990000000000000102', authorHandle: 'demo_setleaks', text: 'Tobias Renner walked away from the show when they refused to match his pay.', postedAt: demoAgo(52), views: 1_240_000, sameStory: true, own: false }, { url: 'https://x.com/demo_tvnotes/status/1990000000000000103', authorHandle: 'demo_tvnotes', text: 'Why Tobias Renner really left: the salary dispute, explained.', postedAt: demoAgo(30), views: 310_000, sameStory: true, own: false }] }, postText: 'He asked for the same pay as everyone else on set.\n\nThe network said no. Tobias Renner left the show.', postedAt: null, ...demoNoWork },
    { id: 3, name: 'Ilse Varga', story: 'В 1997 году судилась со студией из-за невыплаченных процентов.', yearPublic: 1997, counterpart: 'студия', round: 1, period: '2000–2004', status: 'rejected', rejectReason: 'before_min_year', fame: 58, descriptor: 'Актриса', birthYear: 1960, imageUrl: null, hasWiki: true, nichePosts: 0, sources: [{ url: 'https://example.com/varga', title: null }, { url: 'https://example.org/varga-suit', title: null }], clipState: 'pending', clipWaiting: false, clipNote: null, clip: null, xCheck: demoNoCheck, postText: null, postedAt: null, ...demoNoWork },
    { id: 4, name: 'Dana Kole', story: 'Рассказала о разнице в гонорарах в подкасте.', yearPublic: 2022, counterpart: null, round: 2, period: '2020–2023', status: 'rejected', rejectReason: 'low_fame', fame: 12, descriptor: null, birthYear: null, imageUrl: null, hasWiki: false, nichePosts: 0, sources: [{ url: 'https://example.com/kole', title: null }, { url: 'https://example.org/kole-podcast', title: null }], clipState: 'pending', clipWaiting: false, clipNote: null, clip: null, xCheck: demoNoCheck, postText: null, postedAt: null, ...demoNoWork },
  ],
};

export async function fetchThreads(): Promise<ThreadSummary[]> {
  if (isDemo) {
    const d = demoThread;
    return [{ id: d.id, status: d.status, mode: d.mode, round: d.round, error: d.error, createdAt: d.startedAt ?? ago(0), deadlineAt: d.deadlineAt, plot: d.plot?.plot ?? null, heroName: 'Sable Quint', sourceText: 'Sable Quint says she was paid $4 million for the sequel…', found: d.candidates.length, accepted: d.candidates.filter((c) => c.status === 'accepted').length }];
  }
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/threads`);
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { threads: ThreadSummary[] }).threads;
}

export async function fetchThread(id: number): Promise<ThreadDetail> {
  if (isDemo) return structuredClone(demoThread);
  const res = await fetch(`/api/threads/${id}`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as ThreadDetail;
}

export async function fetchThreadLog(id: number): Promise<ThreadLog> {
  if (isDemo) {
    const line = (n: number, kind: ThreadLog['events'][number]['kind'], text: string) => ({ id: n, at: demoAgo(1 - n / 60), kind, text });
    return { status: 'done', error: null, startedAt: demoAgo(1), plot: demoThread.plot?.plot ?? null, heroes: 2, usually: { low: 13, high: 25 }, firstHero: { low: 2, high: 6 }, youtubeRestUntil: null, events: [line(1, 'step', 'Разбираю сюжет'), line(2, 'info', 'ИИ предложил 3: Mirela Stroud, Tobias Renner, Ilse Varga'), line(3, 'drop', 'Ilse Varga: история старше допустимого года'), line(4, 'good', 'Mirela Stroud: подходит · 2018 · известность 74 из 100')] };
  }
  const res = await fetch(`/api/threads/${id}/log`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as ThreadLog;
}

/* ---------- ready posts of all threads ---------- */

export async function fetchPosts(): Promise<PostsResponse> {
  if (isDemo) {
    const topic = { url: 'https://x.com/', author: 'demo', views: 2_300_000, tempoPerHour: 41_000, gain: { views: 610_000, hours: 24 }, measuredAt: demoAgo(1), found: false };
    const posts = demoThread.candidates
      .filter((c) => c.status === 'accepted')
      .map((c) => ({ threadId: demoThread.id, plot: demoThread.plot?.plot ?? null, createdAt: demoAgo(3), category: { slug: 'showbiz', name: 'Шоу-бизнес', tone: 'cool' as const }, hidden: false, topic, own: null, hero: structuredClone(c) }));
    return { posts, toWrite: [], toRecord: [], youtube: { state: 'works', until: null, withoutLinks: 0 }, minViews: 600_000 };
  }
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/posts`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as PostsResponse;
}

/** Returns null on success or the server's message. */
export async function setPosted(candidateId: number, posted: boolean, url = ''): Promise<string | null> {
  if (!isDemo) return act(`/api/candidates/${candidateId}/posted`, { posted, ...(url.trim() ? { url: url.trim() } : {}) });
  const hero = demoThread.candidates.find((c) => c.id === candidateId);
  if (!hero) return 'Пост не найден.';
  hero.postedAt = posted ? new Date().toISOString() : null;
  return null;
}

/* ---------- writing one post ---------- */

const DEMO_REFUSAL = 'В демо-режиме это не работает: нет сервера и ИИ.';
let demoStyle: StyleSettings = { style: 'C', long: true, ownStyle: '' };

/** Each returns null on success or the server's message. */
const ask = async (path: string, body: unknown = {}): Promise<string | null> => (isDemo ? DEMO_REFUSAL : act(path, body));

export const takeHero = (candidateId: number) => ask(`/api/candidates/${candidateId}/take`);
export const askAllClips = (threadId: number) => ask(`/api/threads/${threadId}/clips`);
/** The key videos are watched with: it goes to the server, is tried there and never comes back. */
export const sendVideoKey = (key: string) => ask('/api/video-key', { key });
export const stopThread = (threadId: number) => ask(`/api/threads/${threadId}/stop`);
export const askClip = (candidateId: number, own?: { url: string; startS: number | null; endS: number | null }) => ask(`/api/candidates/${candidateId}/clip`, own);
/** The hero is open and has no times yet: his videos are watched next. */
export const askWatch = (candidateId: number) => ask(`/api/candidates/${candidateId}/watch`);
export const askCheck = (candidateId: number) => ask(`/api/candidates/${candidateId}/check`);
/** A fact check for every draft with a clip that has had none. */
export const askAllChecks = () => ask(`/api/niches/${encodeURIComponent(nicheSlug)}/checks`);
export const askAllWrites = () => ask(`/api/niches/${encodeURIComponent(nicheSlug)}/writes`);
export const stopQueue = () => ask(`/api/niches/${encodeURIComponent(nicheSlug)}/queue/stop`);
export const saveRules = (rules: { minViews: number; windowHours: number }) => ask(`/api/niches/${encodeURIComponent(nicheSlug)}/rules`, rules);
export const askWrite = (candidateId: number) => ask(`/api/candidates/${candidateId}/write`);
export const askEdit = (candidateId: number, instruction: string) => ask(`/api/candidates/${candidateId}/edit`, { instruction });
export const saveText = (candidateId: number, text: string) => ask(`/api/candidates/${candidateId}/text`, { text });
export const undoText = (candidateId: number) => ask(`/api/candidates/${candidateId}/undo`);
/** The posts found about this hero tell another story: the cover goes away for everybody. */
export const sayOtherStory = (candidateId: number) => ask(`/api/candidates/${candidateId}/other-story`);
export const cancelJob = (candidateId: number) => ask(`/api/candidates/${candidateId}/cancel`);
export const askTrim = (clipId: number, startS: number, endS: number) => ask(`/api/clips/${clipId}/trim`, { startS, endS });

export const askStyle = (clipId: number, style: ClipStyle) => ask(`/api/clips/${clipId}/style`, style);

/** One frame of the clip as it will look with these settings. */
export const previewUrl = (clipId: number, style: ClipStyle, atS: number, logo: string | null) =>
  `/api/clips/${clipId}/preview?${new URLSearchParams({ at: atS.toFixed(1), style: JSON.stringify(style), logo: logo ?? '' })}`;

/** The look the last clip was given, and the name of the logo file: it changes with the picture. */
export async function fetchClipStyle(): Promise<{ style: ClipStyle; logo: string | null }> {
  if (isDemo) return { style: PLAIN_STYLE, logo: null };
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/clip-style`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { style: ClipStyle; logo: string | null };
}

export const logoUrl = (logo: string) => `/api/niches/${encodeURIComponent(nicheSlug)}/logo?v=${encodeURIComponent(logo)}`;

export async function uploadLogo(file: File): Promise<string | null> {
  if (isDemo) return DEMO_REFUSAL;
  // The server looks at the bytes; the type only says "a picture is coming".
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/logo`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
  return res.ok ? null : readError(res);
}

/** The operator's own video file for a hero; with the edges only that stretch is taken. */
export async function sendClipFile(candidateId: number, file: File, edges: { startS: number; endS: number } | null, source: { youtubeId: string; startS: number } | null = null): Promise<string | null> {
  if (isDemo) return DEMO_REFUSAL;
  if (file.size > 2 * 1024 ** 3) return 'Файл больше 2 ГБ. Вырежьте нужный отрезок и дайте его.';
  const query = edges ? `?from=${edges.startS}&to=${edges.endS}` : source ? `?video=${source.youtubeId}&at=${Math.floor(source.startS)}` : '';
  const res = await fetch(`/api/candidates/${candidateId}/clip-file${query}`, { method: 'POST', headers: { 'content-type': 'application/x-clip' }, body: file });
  return res.ok ? null : readError(res);
}

/* ---------- the parser in the tab "Сбор" ---------- */

export async function fetchParser(): Promise<ParserState | null> {
  if (isDemo) return null;
  const res = await fetch('/api/parser');
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as ParserResponse).parser;
}

async function tellParser(path: string, body: unknown): Promise<string | null> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch(`/api/parser/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.ok ? null : readError(res);
}
async function askParser<T>(path: string): Promise<T> {
  const res = await fetch(`/api/parser/${path}`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}
export const fetchParserMore = () => askParser<ParserMore>('more');
export const fetchParserPosts = (q: string, account: string, page: number) => askParser<ParserPosts>(`posts?${new URLSearchParams({ q, account, page: String(page) })}`);
export const saveParserGroup = (name: string, accounts: string[], isNew: boolean) => tellParser('groups', { name, accounts, isNew });
export const removeParserGroup = (name: string) => tellParser('groups/remove', { name });
export const scheduleParserGroup = (name: string, hours: number | null) => tellParser('groups/schedule', { name, hours });
export const saveParserSettings = (s: Partial<ParserSettings>) => tellParser('settings', s);
export const copyParser = () => tellParser('copy', {});
export const runParser = (mode: ParserMode, group: string | null = null) => tellParser('run', { mode, group });
export const stopParser = () => tellParser('stop', {});
export const scheduleParser = (plan: { hours: number; mode: ParserMode } | null) => tellParser('schedule', { plan });
export const changeParserAccount = (name: string, remove = false) => tellParser('accounts', { name, remove });

/* ---------- the tab "Видео" ---------- */

export async function fetchVideos(): Promise<VideosResponse> {
  if (isDemo) return { videos: [], presets: [], logo: null, helper: 'none', canHear: false, canHook: false, canFace: false, canBioScan: false };
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/videos`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as VideosResponse;
}

/** Both give the video's number, or the server's refusal in words. */
export async function addVideoLink(url: string, stretch: { startS: number; endS: number | null } | null = null, name?: string, height?: number): Promise<{ id: number } | string> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/videos/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, name, height, ...stretch }) });
  return res.ok ? ((await res.json()) as { id: number }) : readError(res);
}

/** Several videos of the tab joined into one, in this order: the new video's number. */
export async function joinVideos(ids: number[]): Promise<{ id: number } | string> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/videos/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
  return res.ok ? ((await res.json()) as { id: number }) : readError(res);
}

export async function bioScanVideo(id: number, want: { which: 'source' | 'result'; ranges: { startS: number; endS: number | null }[]; sfx: boolean; zoom: boolean; people: { name: string; age: number; ig: string; match: number }[] }): Promise<{ id: number } | string> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch(`/api/videos/${id}/bioscan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(want) });
  return res.ok ? ((await res.json()) as { id: number }) : readError(res);
}

/** The program on the operator's computer that fetches from YouTube. */
export async function fetchHelper(): Promise<HelperState> {
  if (isDemo) return 'none';
  const res = await fetch('/api/helper/state');
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { state: HelperState }).state;
}

/** The command that installs it, with a new key inside. */
export async function helperCommand(): Promise<string> {
  const res = await fetch('/api/helper/key', { method: 'POST' });
  if (!res.ok) throw new Error(await readError(res));
  const { key } = (await res.json()) as { key: string };
  return `curl -fsSL ${window.location.origin}/api/helper/install.sh | bash -s -- ${window.location.origin} ${key}`;
}

export const dropHelper = () => ask('/api/helper/off');

/** The cookies of a YouTube account, for the server to fetch videos signed in. */
export async function sendYoutubeCookies(file: File): Promise<string | null> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch('/api/youtube/cookies', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
  return res.ok ? null : readError(res);
}

export const dropYoutubeCookies = () => ask('/api/youtube/cookies/off');

export async function addVideoClip(clipId: number): Promise<{ id: number } | string> {
  if (isDemo) return DEMO_REFUSAL;
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/videos/clip`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clipId }) });
  return res.ok ? ((await res.json()) as { id: number }) : readError(res);
}

/** `onShare`: per cent of the file sent. Only this older way of sending tells it. */
export function addVideoFile(file: File, onShare: (percent: number) => void): Promise<{ id: number } | string> {
  if (isDemo) return Promise.resolve(DEMO_REFUSAL);
  if (file.size > 2 * 1024 ** 3) return Promise.resolve('Файл больше 2 ГБ. Вырежьте нужную часть и загрузите её.');
  return new Promise((resolve, reject) => {
    const sent = new XMLHttpRequest();
    sent.open('POST', `/api/niches/${encodeURIComponent(nicheSlug)}/videos/file?${new URLSearchParams({ name: file.name })}`);
    sent.setRequestHeader('content-type', 'application/x-clip');
    sent.upload.onprogress = (e) => e.lengthComputable && onShare(Math.floor((e.loaded / e.total) * 100));
    sent.onerror = () => reject(new Error('Сервер панели не отвечает.'));
    sent.onload = () => {
      const res = new Response(sent.responseText, { status: sent.status });
      (res.ok ? (res.json() as Promise<{ id: number }>) : readError(res)).then(resolve, reject);
    };
    sent.send(file);
  });
}

export const askVideo = (id: number, edit: VideoEdit) => ask(`/api/videos/${id}/make`, edit);
/** Has the model look at the first seconds and think up a hook by the operator's words. */
export const askVideoHook = (id: number, want: { ask: string; startS: number; seconds: number; speed: number; face?: boolean }) => ask(`/api/videos/${id}/hook`, want);
export const cancelVideo = (id: number) => ask(`/api/videos/${id}/cancel`);
export const splitVideo = (id: number, ranges: { startS: number; endS: number | null }[], look: EditLook | null, face = false) => ask(`/api/videos/${id}/split`, { ranges, look, face });
export const mp3Url = (id: number, which: 'source' | 'result') => `/api/videos/${id}/mp3?which=${which}`;
export const partsZipUrl = (id: number) => `/api/videos/${id}/parts.zip`;
export const removeVideo = (id: number) => ask(`/api/videos/${id}/remove`);
export const resetVideo = (id: number) => ask(`/api/videos/${id}/reset`);
export const saveVideoPreset = (name: string, look: EditLook) => ask(`/api/niches/${encodeURIComponent(nicheSlug)}/video-presets`, { name, look });
export const dropVideoPreset = (id: number) => ask(`/api/video-presets/${id}/remove`);

/** `name` changes with every new result, so the browser never shows the old file from its memory. */
export const videoUrl = (id: number, what: 'source' | 'result' | 'poster', name = '') => `/api/videos/${id}/${what}?${new URLSearchParams({ v: name })}`;
/** One frame of the video as it will look with these settings. */
export const videoPreviewUrl = (id: number, edit: VideoEdit, atS: number, logo: string | null) =>
  `/api/videos/${id}/preview?${new URLSearchParams({ at: atS.toFixed(1), edit: JSON.stringify(edit), logo: logo ?? '' })}`;

export async function fetchFacts(candidateId: number): Promise<Dossier> {
  const res = await fetch(`/api/candidates/${candidateId}/facts`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as Dossier;
}

export async function fetchStyle(): Promise<StyleSettings> {
  if (isDemo) return demoStyle;
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/style`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StyleSettings;
}

export async function saveStyle(style: StyleSettings): Promise<string | null> {
  if (!isDemo) return act(`/api/niches/${encodeURIComponent(nicheSlug)}/style`, style);
  demoStyle = style;
  return null;
}

export async function setHidden(candidateId: number, hidden: boolean): Promise<string | null> {
  return isDemo ? DEMO_REFUSAL : act(`/api/candidates/${candidateId}/hidden`, { hidden });
}

/* ---------- analytics ---------- */

const demoAnalytics: Analytics = {
  windowHours: 30,
  minViews: 600_000,
  categories: [
    { name: 'шоу-бизнес', posts: 412, hits: 9, hitViews: 14_300_000 },
    { name: 'разводы', posts: 96, hits: 4, hitViews: 6_900_000 },
    { name: 'спорт', posts: 230, hits: 3, hitViews: 3_800_000 },
    { name: 'деньги: потери и обман', posts: 61, hits: 2, hitViews: 2_600_000 },
    { name: 'тру-крайм', posts: 88, hits: 1, hitViews: 970_000 },
    { name: 'без категории', posts: 37, hits: 0, hitViews: 0 },
  ],
  authors: [
    { handle: 'demo_setleaks', posts: 21, hits: 5, bestViews: 2_610_000 },
    { handle: 'demo_tvnotes', posts: 18, hits: 1, bestViews: 970_000 },
  ],
  files: [{ source: 'feed_result', receivedAt: ago(0.2 * HOUR), broken: null, posts: 35, created: 7, measured: 31, skipped: 0, filtered: 12, noPicture: 4, textCut: 2 }],
  own: [{ name: 'Mirela Stroud', plot: 'звезде недоплатили', postedAt: ago(20 * HOUR), url: 'https://x.com/demo_own/status/1990000000000000201', views: 184_000 }],
  worked: [{ by: 'topic', name: 'разводы', posts: 1, usual: 184_000, best: 184_000 }, { by: 'style', name: 'Разбор', posts: 1, usual: 184_000, best: 184_000 }],
  hours: [{ from: 12, posts: 9, hits: 2 }, { from: 18, posts: 14, hits: 5 }],
  heroes: [
    { name: 'Sable Quint', posts: 4, bestViews: 2_040_000, fame: 71 },
    { name: 'Orrin Vale', posts: 3, bestViews: 2_610_000, fame: 78 },
    { name: 'Bram Lockridge', posts: 2, bestViews: 970_000, fame: 0 },
  ],
  threads: [
    { status: 'done', count: 6 },
    { status: 'partial', count: 9 },
    { status: 'failed', count: 2 },
    { status: 'searching', count: 1 },
  ],
  candidates: { accepted: 58, rejected: 141, manual: 7, reasons: [{ reason: 'low_fame', count: 64 }, { reason: 'no_sources', count: 38 }, { reason: 'recent_repeat', count: 21 }, { reason: 'before_min_year', count: 12 }, { reason: 'year_unknown', count: 7 }, { reason: 'minor', count: 6 }] },
  clips: { found: 31, none: 19, error: 3, pending: 5 },
  llm: [
    { provider: 'claude-cli', ok: 212, quota: 0, error: 3 },
    { provider: 'gemini-cli', ok: 540, quota: 14, error: 9 },
  ],
  spend: { todayUsd: 1.1, weekUsd: 6.4, since: ago(6 * 24 * HOUR), purposes: [{ name: 'проверка героев', calls: 40, tokens: 610_000, costUsd: 2.9 }, { name: 'текст поста', calls: 22, tokens: 140_000, costUsd: 1.2 }] },
  days: Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.now() - i * 24 * HOUR).toISOString().slice(0, 10), posts: 1840 - i * 110, measurements: 5200 - i * 300 })),
};

export async function fetchAnalytics(): Promise<Analytics> {
  if (isDemo) return structuredClone(demoAnalytics);
  const res = await fetch(`/api/niches/${encodeURIComponent(nicheSlug)}/analytics`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as Analytics;
}

/* ---------- sign-in ---------- */

/** Whether the server asks for a password and whether this browser is already signed in. */
export async function fetchSession(): Promise<{ required: boolean; ok: boolean }> {
  if (isDemo) return { required: false, ok: true };
  const res = await fetch('/api/session');
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { required: boolean; ok: boolean };
}

/** Returns null on success or the server's message. */
export async function login(password: string): Promise<string | null> {
  return act('/api/login', { password });
}

export async function logout(): Promise<void> {
  await act('/api/logout');
}
