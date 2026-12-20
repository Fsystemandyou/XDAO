/** What is known for certain about a post, put into numbered lines: the screen shows them, the model may only point at them. */
import { fineNumber, median, perThousand, textTraits, USUAL_NEEDS, usualViews, type AccountPost, type Fact } from '@xdao/shared';

const HOUR_MS = 3_600_000;

const ru = (n: number, digits = 1) => n.toFixed(digits).replace(/\.?0+$/, '').replace('.', ',');
const rate = (n: number) => ru(n, n < 1 ? 2 : 1);
const many = (n: number) => fineNumber(n).replace('.', ',');
const span = (hours: number) => (hours < 72 ? `${Math.max(1, Math.round(hours))} ч` : `${Math.round(hours / 24)} д`);

export interface NichePost {
  text: string;
  views: number;
  video: boolean;
  picture: boolean;
}

export interface FactsRequest {
  post: AccountPost;
  /** The account's posts, this one among them. */
  posts: AccountPost[];
  followers: number | null;
  niche: NichePost[];
  timeZone: string;
  now: Date;
}

const hourIn = (iso: string, timeZone: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso)));
const kindOf = (p: { media: AccountPost['media'] }) => (p.media?.kind === 'video' ? 'с видео' : p.media ? 'с картинкой' : 'без картинки и видео');

const RATES = [
  ['likes', 'лайков'],
  ['reposts', 'репостов'],
  ['replies', 'ответов'],
  ['bookmarks', 'закладок'],
] as const;

/** Fewer posts than this on either side say nothing about an hour or a kind of post. */
const SIDE_NEEDS = 4;

export function buildFacts({ post, posts, followers, niche, timeZone, now }: FactsRequest): Fact[] {
  const lines: string[] = [];
  const views = post.measures.views.now;
  const ageHours = (now.getTime() - Date.parse(post.postedAt)) / HOUR_MS;
  const others = posts.filter((p) => p.postId !== post.postId && p.measures.views.now !== null && now.getTime() - Date.parse(p.postedAt) >= 48 * HOUR_MS);
  const usual = usualViews(posts.map((p) => ({ postId: p.postId, postedAt: p.postedAt, views: p.measures.views.now })), post.postId, now);
  const viewsOf = (list: AccountPost[]) => list.map((p) => p.measures.views.now!);

  if (views !== null) {
    lines.push(
      usual === null
        ? `Просмотров ${many(views)} за ${span(ageHours)}. Сравнить с обычным нельзя: у аккаунта меньше ${USUAL_NEEDS} постов старше двух суток.`
        : `Просмотров ${many(views)} за ${span(ageHours)}. Обычно пост этого аккаунта набирает ${many(usual)} (середина по последним постам), итог: ×${ru(views / usual, 2)} к обычному.`,
    );
    if (followers) lines.push(`Подписчиков ${many(followers)}. Просмотров на одного подписчика: ${ru(views / followers, views / followers < 0.1 ? 3 : 1)}.`);
  }
  const { gain, hours } = post.measures.views;
  if (gain !== null && hours !== null && ageHours > 26) lines.push(`За последние ${span(hours)} прибавилось ${many(gain)} просмотров${views ? ` (${ru((gain / views) * 100)}% всех)` : ''}.`);

  // How those who saw it answered, against the account's own usual: tells a post few were shown from one few cared about.
  const compared = RATES.flatMap(([measure, name]) => {
    const own = perThousand(post.measures[measure].now, views);
    const usualRate = median(others.flatMap((p) => perThousand(p.measures[measure].now, p.measures.views.now) ?? []));
    return own === null ? [] : [{ name, own, usual: others.length >= USUAL_NEEDS ? usualRate : null }];
  });
  if (compared.length > 0) lines.push(`На тысячу просмотров: ${compared.map((c) => `${c.name} ${rate(c.own)}${c.usual !== null ? ` (обычно ${rate(c.usual)})` : ''}`).join(', ')}.`);
  const response = median(compared.filter((c) => c.usual !== null && c.usual > 0).map((c) => c.own / c.usual!));
  if (response !== null && usual !== null && views !== null && post.verdict !== 'early') {
    const wide = views / usual;
    if (wide < 0.6 && response >= 0.9) lines.push('Те, кто увидел пост, откликались не хуже обычного, но увидели его немногие: дело скорее в показах, чем в самом посте.');
    else if (wide < 0.6) lines.push('И увидели пост немногие, и откликались они слабее обычного: он не зацепил уже первых читателей.');
    else if (wide >= 1.3 && response < 0.7) lines.push('Показов было много, но откликались слабее обычного: посмотрели и прошли мимо.');
  }

  const part = Math.floor(hourIn(post.postedAt, timeZone) / 6);
  const sameHours = viewsOf(others.filter((p) => Math.floor(hourIn(p.postedAt, timeZone) / 6) === part));
  const otherHours = viewsOf(others.filter((p) => Math.floor(hourIn(p.postedAt, timeZone) / 6) !== part));
  const at = `Вышел: ${new Intl.DateTimeFormat('ru-RU', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone }).format(new Date(post.postedAt))} (${timeZone}).`;
  lines.push(
    sameHours.length >= SIDE_NEEDS && otherHours.length >= SIDE_NEEDS
      ? `${at} Посты аккаунта, вышедшие с ${part * 6} до ${part * 6 + 6} часов, набирают обычно ${many(median(sameHours)!)} (их ${sameHours.length}), в другое время ${many(median(otherHours)!)} (их ${otherHours.length}).`
      : `${at} Судить по часам рано: постов для сравнения мало.`,
  );

  const near = posts.filter((p) => p.postId !== post.postId).map((p) => (Date.parse(p.postedAt) - Date.parse(post.postedAt)) / HOUR_MS);
  const before = near.filter((h) => h <= 0 && h > -3).length;
  const after = near.filter((h) => h > 0 && h < 1.5).length;
  if (before + after > 0) lines.push(`Рядом вышли другие посты этого аккаунта: за три часа до него ${before}, в следующие полтора часа ${after}. Посты одного автора подряд мешают друг другу.`);

  const t = textTraits(post.text);
  lines.push(
    `Текст: ${t.chars} знаков, абзацев ${t.paragraphs}. Первое предложение ${t.firstChars} знаков, ${t.numberFirst ? 'с числом' : 'без числа'}. Прямая цитата ${t.quote ? 'есть' : 'не найдена'}, вопрос ${t.question ? 'есть' : 'не найден'}.${t.link ? ' Есть внешняя ссылка.' : ''}${t.hashtags > 0 ? ` Хештегов: ${t.hashtags}.` : ''}`,
  );

  const kind = kindOf(post);
  const sameKind = viewsOf(others.filter((p) => kindOf(p) === kind));
  const otherKind = viewsOf(others.filter((p) => kindOf(p) !== kind));
  lines.push(
    `Пост ${kind}${post.videoS ? `, длина видео ${Math.round(post.videoS)} с` : ''}.${sameKind.length >= SIDE_NEEDS && otherKind.length >= SIDE_NEEDS ? ` Такие посты аккаунта набирают обычно ${many(median(sameKind)!)} (их ${sameKind.length}), остальные ${many(median(otherKind)!)} (их ${otherKind.length}).` : ''}`,
  );

  // The niche as the panel has it: the collector brings posts that already have views, so this compares winners with winners.
  const groups = [
    { name: 'с видео', of: niche.filter((p) => p.video) },
    { name: 'с картинкой', of: niche.filter((p) => p.picture && !p.video) },
    { name: 'до 280 знаков', of: niche.filter((p) => p.text.length <= 280) },
    { name: '281–900 знаков', of: niche.filter((p) => p.text.length > 280 && p.text.length <= 900) },
    { name: 'длиннее 900 знаков', of: niche.filter((p) => p.text.length > 900) },
  ].filter((g) => g.of.length >= 20);
  if (groups.length >= 2) lines.push(`В нише за 60 дней (только посты, которые заметил сборщик) середина по просмотрам: ${groups.map((g) => `${g.name} ${many(median(g.of.map((p) => p.views))!)} (${g.of.length} шт.)`).join(', ')}.`);

  return lines.map((text, i) => ({ id: `F${i + 1}`, text }));
}
