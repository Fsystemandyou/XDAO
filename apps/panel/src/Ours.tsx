import {
  agoLabel,
  ageLabel,
  dayWord,
  fineNumber,
  countWord,
  hoursAgo,
  OURS_ORDER,
  OURS_SHOW,
  oursCounts,
  oursDaySum,
  oursFound,
  oursIs,
  oursOrdered,
  readable,
  type AccountPost,
  type Grown,
  type Measure,
  type OursOrder,
  type OursShow,
  type OwnAccount,
  type OwnAccountResponse,
  type OwnAccountsResponse,
  type OwnState,
  type PostVerdict,
  type RisingPost,
} from '@xdao/shared';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { addOwnAccount, askAnalysis, fetchOwnAccount, fetchOwnAccounts, removeOwnAccount } from './api';
import { FiltersButton, type InForce } from './Fold';
import { Growth } from './OursGrowth';
import { useKept } from './kept';
import { Loading } from './Logo';
import { Spark, spanLabel } from './Metrics';
import { Analysis, AnalysisProgress, isGoing } from './OursAnalysis';
import { LearnedNote, Works } from './OursPicture';
import { risingLine, RisingPosts } from './Rising';
import { go, idOf } from './route';
import { useRefresh } from './Writing';

const STATE: Record<OwnState, { label: string; hint: string | null }> = {
  new: { label: 'читаю', hint: 'Панель читает аккаунт, это меньше минуты.' },
  active: { label: 'активен', hint: null },
  quiet: { label: 'молчит', hint: 'Больше трёх суток без новых постов.' },
  closed: { label: 'закрыт', hint: 'Аккаунт закрытый: посты видны только его подписчикам, читать нечего.' },
  missing: { label: 'не найден', hint: 'X такого аккаунта не показывает: он удалён, переименован или заблокирован, либо в имени опечатка. Панель проверяет его снова каждый час.' },
};

export const VERDICT: Record<PostVerdict, string> = {
  hit: 'залетел',
  good: 'выше обычного',
  usual: 'как обычно',
  low: 'не зашёл',
  early: 'ещё набирает',
  unknown: 'мало данных',
};

const SHOWN: { id: Measure; name: string }[] = [
  { id: 'views', name: 'Просмотры' },
  { id: 'likes', name: 'Лайки' },
  { id: 'reposts', name: 'Репосты' },
  { id: 'replies', name: 'Ответы' },
  { id: 'bookmarks', name: 'Закладки' },
];

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fineNumber(Math.abs(n))}`;
export const timesLabel = (times: number) => `×${(times >= 10 ? Math.round(times) : Math.round(times * 10) / 10).toString().replace('.', ',')}`;
/** Two digits for what is far below the usual: "×0,02" is not "×0". */
export const timesExact = (times: number) => (times < 0.01 ? '×0,01 и меньше' : times < 0.1 ? `×${times.toFixed(2).replace('.', ',')}` : timesLabel(times));

export function Verdict({ verdict, times }: { verdict: PostVerdict; times: number | null }) {
  return (
    <span className={`verdict is-${verdict}`} title={times === null ? 'Нужно хотя бы пять постов старше двух суток.' : 'Во сколько раз больше или меньше, чем обычно набирает пост этого аккаунта.'}>
      {VERDICT[verdict]}
      {times !== null && <b>{timesExact(times)}</b>}
    </span>
  );
}

function Number_({ name, grown, note }: { name: string; grown: Grown; note?: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {grown.now === null ? '—' : fineNumber(grown.now)}
        <small className={grown.gain ? 'is-up' : undefined}>{grown.gain === null ? (note ?? 'прироста ещё нет') : `${signed(grown.gain)} ${spanLabel(grown.hours ?? 24)}`}</small>
      </dd>
    </div>
  );
}

/** Followers and the counts of all posts of the month, each with what it gained. */
function Totals({ a }: { a: OwnAccount }) {
  const f = a.followers;
  return (
    <dl className="ours-numbers">
      <div>
        <dt>
          Подписчики <Spark values={f.spark} />
        </dt>
        <dd>
          {f.now === null ? '—' : fineNumber(f.now)}
          <small className={f.day ? 'is-up' : undefined}>{f.day === null ? 'прирост будет завтра' : `${signed(f.day)} за сутки${f.week === null ? '' : `, ${signed(f.week)} за неделю`}`}</small>
        </dd>
      </div>
      {SHOWN.map((m) => (
        <Number_ key={m.id} name={m.name} grown={{ ...a.totals[m.id], hours: 24 }} />
      ))}
    </dl>
  );
}

function Who({ a }: { a: OwnAccount }) {
  const state = STATE[a.state];
  return (
    <div className="ours-who">
      {a.avatarUrl ? <img src={a.avatarUrl} alt="" width={44} height={44} referrerPolicy="no-referrer" /> : <span className="ours-noface" aria-hidden="true" />}
      <div>
        <p className="ours-name">
          <b>@{a.handle}</b>
          <span className={`state state-own-${a.state}`}>{state.label}</span>
          {a.niche && (
            <span className="fact" title={a.niche.basis}>
              ниша: {a.niche.name}
            </span>
          )}
        </p>
        <p className="row-meta">
          {a.lastPostAt ? `последний пост ${agoLabel(a.lastPostAt)}` : a.state === 'new' ? 'ещё не прочитан' : 'постов за 90 дней нет'}
          {a.readAt && ` · прочитан ${agoLabel(a.readAt)}`}
        </p>
      </div>
    </div>
  );
}

const month = (a: OwnAccount) =>
  `За 30 дней ${a.posts.month} ${countWord(a.posts.month, ['пост', 'поста', 'постов'])}, за неделю ${a.posts.week}.${a.usualViews === null ? '' : ` Обычно пост набирает ${fineNumber(a.usualViews)}.`}${a.best ? ` Лучший: ${fineNumber(a.best.views)}.` : ''}`;

function Trouble({ a }: { a: OwnAccount }) {
  const hint = STATE[a.state].hint;
  if (!hint && !a.trouble) return null;
  return <p className="run-note is-warn">{a.trouble ? `Прочиталось не всё: ${a.trouble}. Панель сама попробует снова.` : hint}</p>;
}

function Remove({ a, onDone }: { a: OwnAccount; onDone: () => void }) {
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!sure) {
    return (
      <button type="button" className="btn" onClick={() => setSure(true)}>
        Убрать
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() =>
          removeOwnAccount(a.id)
            .then((refusal) => (refusal ? setError(refusal) : onDone()))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не получилось.'))
        }
      >
        Да, убрать @{a.handle}
      </button>
      <button type="button" className="btn" onClick={() => setSure(false)}>
        Оставить
      </button>
      <p className="row-meta">{error ?? 'Из X ничего не удаляется. Если вернуть аккаунт, его история вернётся тоже.'}</p>
    </>
  );
}

/* ---------- the day ---------- */

type Day = OwnAccountsResponse['day'];

const SHOW_LABEL: Record<OursShow, string> = {
  all: 'все',
  posted: 'постили сегодня',
  postedYesterday: 'постили вчера',
  skipped: 'пропустили сегодня',
  skippedYesterday: 'пропустили вчера',
  quiet: 'молчат 3+ суток',
  broken: 'чтение с перебоями',
};

const ORDER_LABEL: Record<OursOrder, string> = {
  added: 'как добавлены',
  last: 'свежий пост выше',
  oldest: 'дольше всех без постов',
  today: 'больше постов сегодня',
  todayViews: 'больше просмотров сегодня',
  followers: 'больше подписчиков',
  followersDay: 'прирост подписчиков за сутки',
  viewsDay: 'прирост просмотров за сутки',
  name: 'по имени',
};

const clock = (at: string, timeZone: string) => new Date(at).toLocaleTimeString('ru-RU', { timeZone, hour: '2-digit', minute: '2-digit' });

/** "сегодня в 14:40", "вчера в 18:05", "17.12 в 09:30": by the clock of the report's time zone. */
function whenLabel(at: string, day: Day): string {
  const word = dayWord(at, day.from);
  const date = new Date(at).toLocaleDateString('ru-RU', { timeZone: day.timeZone, day: '2-digit', month: '2-digit' });
  return `${word === 'today' ? 'сегодня' : word === 'yesterday' ? 'вчера' : date} в ${clock(at, day.timeZone)}`;
}

const sinceLabel = (at: string) => (hoursAgo(at) < 1 ? 'меньше часа назад' : `${ageLabel(hoursAgo(at))} назад`);

/** "Europe/Warsaw, GMT+1": where the day's midnight is. */
function zoneLabel(timeZone: string): string {
  const short = new Intl.DateTimeFormat('ru-RU', { timeZone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
  return short ? `${timeZone}, ${short}` : timeZone;
}

const postsWord = (n: number) => `${n} ${countWord(n, ['пост', 'поста', 'постов'])}`;
const maybe = (n: number | null) => (n === null ? '—' : fineNumber(n));

function DaySum({ accounts, day }: { accounts: OwnAccount[]; day: Day }) {
  const s = oursDaySum(accounts);
  const tiles: { name: string; value: string; note: string; warm?: boolean }[] = [
    { name: 'Постили', value: `${s.posted} из ${s.readable}`, note: s.skipped > 0 ? `пропустили ${s.skipped}` : s.readable > 0 ? 'отметились все' : 'читать пока нечего', warm: s.skipped > 0 },
    { name: 'Постов', value: String(s.posts), note: `и ретвитов ${s.reposts}` },
    { name: 'Просмотры', value: maybe(s.totals.views), note: 'у сегодняшних постов' },
    { name: 'Лайки', value: maybe(s.totals.likes), note: 'у сегодняшних постов' },
    { name: 'Репосты', value: maybe(s.totals.reposts), note: 'у сегодняшних постов' },
    { name: 'Закладки', value: maybe(s.totals.bookmarks), note: 'у сегодняшних постов' },
  ];
  return (
    <section className="ours-day" aria-label="Сегодня">
      <p className="ours-day-title">
        <b>Сегодня</b> с 00:00 по {zoneLabel(day.timeZone)}, цифры свежего замера
      </p>
      <dl className="ours-numbers">
        {tiles.map((t) => (
          <div key={t.name}>
            <dt>{t.name}</dt>
            <dd>
              {t.value}
              <small className={t.warm ? 'is-up' : undefined}>{t.note}</small>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const repostWord = (n: number) => `${n} ${countWord(n, ['ретвит', 'ретвита', 'ретвитов'])}`;
const whose = (of: string[]) => (of.length === 0 ? '' : `: ${of.slice(0, 4).map((h) => `@${h}`).join(', ')}${of.length > 4 ? ` и ещё ${of.length - 4}` : ''}`);

/** Under the account's name: what it posted today, or that it skipped the day and since when it is silent. */
function TodayLine({ a, day }: { a: OwnAccount; day: Day }) {
  const t = a.today;
  const reposts = t.reposts > 0 && <span title="Ретвиты постами не считаются: это чужие посты или повтор своего.">{repostWord(t.reposts)}{whose(t.repostOf)}</span>;
  if (t.posts > 0) {
    const counts = [
      [t.totals.views, 'просм.'],
      [t.totals.likes, 'лайк.'],
      [t.totals.reposts, 'репост.'],
      [t.totals.replies, 'отв.'],
      [t.totals.bookmarks, 'заклад.'],
    ] as const;
    return (
      <p className="ours-today is-done">
        <b>Сегодня {postsWord(t.posts)}</b>
        <span>в {t.at.map((at) => clock(at, day.timeZone)).join(', ')}</span>
        {counts.map(([n, word]) => n !== null && <span key={word}>{fineNumber(n)} {word}</span>)}
        {reposts}
      </p>
    );
  }
  if (!readable(a)) return null;
  return (
    <p className="ours-today is-skip">
      <b>Сегодня постов нет</b>
      <span>{a.lastPostAt ? `последний ${whenLabel(a.lastPostAt, day)}, ${sinceLabel(a.lastPostAt)}` : 'постов за 90 дней нет'}</span>
      {t.reposts > 0 && <span>только {repostWord(t.reposts)}{whose(t.repostOf)}</span>}
    </p>
  );
}

function Table({ accounts, day }: { accounts: OwnAccount[]; day: Day }) {
  return (
    <div className="ours-table-wrap">
      <table className="ours-table">
        <thead>
          <tr>
            <th>Аккаунт</th>
            <th>Сегодня</th>
            <th>Последний пост</th>
            <th className="is-num">Просмотры сегодня</th>
            <th className="is-num">Лайки сегодня</th>
            <th className="is-num">Подписчики</th>
            <th className="is-num">Просмотры за сутки</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.id} className={oursIs(a, 'skipped') ? 'is-skip' : undefined}>
              <td>
                <div className="ours-table-acc">
                <button type="button" className="ours-table-who" disabled={a.state === 'new'} onClick={() => go(['ours', a.id])} title="Посты аккаунта">
                  {a.avatarUrl ? <img src={a.avatarUrl} alt="" width={28} height={28} referrerPolicy="no-referrer" /> : <span className="ours-noface" aria-hidden="true" />}
                  <b>@{a.handle}</b>
                </button>
                <span className={`state state-own-${a.state}`}>{STATE[a.state].label}</span>
                </div>
              </td>
              <td>
                {a.today.posts > 0 ? (
                  <>
                    <b>{postsWord(a.today.posts)}</b>
                    <small>в {a.today.at.map((at) => clock(at, day.timeZone)).join(', ')}</small>
                  </>
                ) : readable(a) ? (
                  <b className="is-warm">пропуск</b>
                ) : (
                  '—'
                )}
                {a.today.reposts > 0 && <small>{repostWord(a.today.reposts)}</small>}
              </td>
              <td>
                {a.lastPostAt ? (
                  <>
                    {whenLabel(a.lastPostAt, day)}
                    <small>{sinceLabel(a.lastPostAt)}</small>
                  </>
                ) : a.state === 'new' ? (
                  '—'
                ) : (
                  <small>нет за 90 дней</small>
                )}
              </td>
              <td className="is-num">{maybe(a.today.totals.views)}</td>
              <td className="is-num">{maybe(a.today.totals.likes)}</td>
              <td className="is-num">
                {maybe(a.followers.now)}
                {a.followers.day !== null && <small className={a.followers.day > 0 ? 'is-up' : undefined}>{signed(a.followers.day)}</small>}
              </td>
              <td className="is-num">{a.totals.views.gain === null ? '—' : signed(a.totals.views.gain)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function List({ rising }: { rising: RisingPost[] }) {
  const [data, setData] = useState<OwnAccountsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handle, setHandle] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const load = useCallback(
    () =>
      fetchOwnAccounts()
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить.')),
    [],
  );
  useEffect(() => void load(), [load]);
  useRefresh(load, data?.accounts.some((a) => a.state === 'new') ?? false, 60_000);
  const [showKept, setShow] = useKept('ours-show', 'all');
  const [orderKept, setOrder] = useKept('ours-list-order', 'added');
  const [viewKept, setView] = useKept('ours-view', 'cards');
  const [query, setQuery] = useState('');
  const show = OURS_SHOW.find((s) => s === showKept) ?? 'all';
  const order = OURS_ORDER.find((o) => o === orderKept) ?? 'added';
  const table = viewKept === 'table';
  const counts = useMemo(() => oursCounts(data?.accounts ?? []), [data]);
  const shown = useMemo(() => oursOrdered((data?.accounts ?? []).filter((a) => oursIs(a, show) && oursFound(a, query)), order), [data, show, query, order]);
  const narrowed = show !== 'all' || query.trim() !== '';
  const [filtersOpen, setFiltersOpen] = useState(false);
  const inForce: InForce[] = [
    ...(show !== 'all' ? [{ label: SHOW_LABEL[show], off: () => setShow('all') }] : []),
    ...(order !== 'added' ? [{ label: ORDER_LABEL[order], off: () => setOrder('added') }] : []),
  ];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    addOwnAccount(handle)
      .then((refusal) => {
        setMessage(refusal);
        if (!refusal) setHandle('');
        return load();
      })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Не получилось.'));
  };

  return (
    <main className="page">
      <div className="title-row">
        <h1>Аккаунты</h1>
        {data && data.accounts.length > 0 && <p className="title-count">цифры под аккаунтом: посты за 30 дней вместе, прирост за сутки</p>}
      </div>
      <form className="inline-form" onSubmit={submit}>
        <label className="grow">
          Аккаунт, с которого вы постите
          <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@имя или ссылка на профиль" maxLength={200} autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit" className="btn btn-solid" disabled={!handle.trim()}>
          Добавить
        </button>
      </form>
      {message && (
        <p className="run-note is-error" role="alert">
          {message}
        </p>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          <span>Данные не загрузились. {error}</span>
          <button type="button" className="btn" onClick={() => void load()}>
            Загрузить снова
          </button>
        </div>
      )}
      <RisingPosts posts={rising} />
      {data?.readingOff && <p className="run-note is-warn">Чтение постов по ссылкам выключено в .env (POST_READ_URL=off), поэтому цифры обновляться не будут.</p>}
      {!data && !error && <Loading text="Загружаю…" />}
      {data?.accounts.length === 0 && (
        <div className="empty">
          <p>Здесь будут ваши аккаунты: подписчики, просмотры и прирост, а у каждого поста кнопка «Анализировать».</p>
          <p>Пароль не нужен: панель читает только то, что видно всем.</p>
        </div>
      )}
      {data && data.accounts.length > 0 && (
        <>
          <DaySum accounts={data.accounts} day={data.day} />
          <div className="ours-tools">
            <div className="views ours-tools-row">
              <input className="find" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти аккаунт: @имя" aria-label="Найти аккаунт" autoComplete="off" spellCheck={false} />
              <FiltersButton open={filtersOpen} onToggle={() => setFiltersOpen(!filtersOpen)} controls="ours-filters" inForce={inForce} />
              <span className="filters-gap" aria-hidden="true" />
              <span className="views" role="group" aria-label="Вид">
                <button type="button" className={table ? 'chip' : 'chip is-on'} aria-pressed={!table} onClick={() => setView('cards')}>
                  карточки
                </button>
                <button type="button" className={table ? 'chip is-on' : 'chip'} aria-pressed={table} onClick={() => setView('table')}>
                  таблица
                </button>
              </span>
            </div>
            <div id="ours-filters" hidden={!filtersOpen}>
              <div className="filters" role="group" aria-label="Какие аккаунты показать">
                {OURS_SHOW.filter((s) => s !== 'broken' || counts.broken > 0 || show === 'broken').map((s) => (
                  <button key={s} type="button" className={s === show ? 'chip is-on' : 'chip'} aria-pressed={s === show} onClick={() => setShow(s)}>
                    {SHOW_LABEL[s]} <b>{counts[s]}</b>
                  </button>
                ))}
              </div>
              <div className="filters" role="group" aria-label="Порядок">
                {OURS_ORDER.map((o) => (
                  <button key={o} type="button" className={o === order ? 'chip is-on' : 'chip'} aria-pressed={o === order} onClick={() => setOrder(o)}>
                    {ORDER_LABEL[o]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {counts.broken > 0 && (
            <p className="run-note is-warn">
              У {counts.broken} {countWord(counts.broken, ['аккаунта', 'аккаунтов', 'аккаунтов'])} чтение сейчас с перебоями: новые посты могут появляться с задержкой. Причина написана в карточке, фильтр «чтение с перебоями» покажет их.
            </p>
          )}
          {shown.length === 0 && (
            <div className="empty">
              <p>{show === 'skipped' && !query.trim() ? 'Сегодня никто не пропустил: все читаемые аккаунты уже постили.' : 'Под этот фильтр не попал ни один аккаунт.'}</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setShow('all');
                  setQuery('');
                }}
              >
                Показать все
              </button>
            </div>
          )}
          {narrowed && shown.length > 0 && (
            <p className="row-meta">
              Показано {shown.length} из {data.accounts.length}
            </p>
          )}
          {table && shown.length > 0 && <Table accounts={shown} day={data.day} />}
        </>
      )}
      <div className="ours-list">
        {(data && !table ? shown : []).map((a) => (
          <section key={a.id} className="ours-card" aria-label={`@${a.handle}`}>
            <div className="ours-head">
              <Who a={a} />
              <div className="ours-buttons">
                <button type="button" className="btn btn-solid" disabled={a.state === 'new'} onClick={() => go(['ours', a.id])}>
                  Посты
                </button>
                <a className="btn" href={`https://x.com/${a.handle}`} target="_blank" rel="noreferrer">
                  Открыть в X
                </a>
                <Remove a={a} onDone={() => void load()} />
              </div>
            </div>
            <Trouble a={a} />
            <TodayLine a={a} day={data!.day} />
            {a.followers.now !== null && <Totals a={a} />}
            {a.posts.month > 0 && <p className="row-hint">{month(a)}</p>}
          </section>
        ))}
      </div>
      {data && data.accounts.length > 0 && <LearnedNote learned={data.learned} />}
    </main>
  );
}

/* ---------- one account ---------- */

const ORDERS = [
  { id: 'new', label: 'свежие' },
  { id: 'views', label: 'по просмотрам' },
  { id: 'times', label: 'лучше обычного' },
  { id: 'worst', label: 'не зашли' },
] as const;
type Order = (typeof ORDERS)[number]['id'];

function ordered(posts: AccountPost[], order: Order): AccountPost[] {
  if (order === 'new') return posts;
  if (order === 'views') return [...posts].sort((a, b) => (b.measures.views.now ?? -1) - (a.measures.views.now ?? -1));
  const judged = posts.filter((p) => p.times !== null && (order === 'times' || p.verdict === 'low'));
  return [...judged].sort((a, b) => (order === 'times' ? b.times! - a.times! : a.times! - b.times!));
}

function useAnalyse(load: () => Promise<unknown>) {
  const [refusal, setRefusal] = useState<{ postId: string; text: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const ask = (postId: string) => {
    setAsking(postId);
    setRefusal(null);
    askAnalysis(postId)
      .then((text) => text && setRefusal({ postId, text }))
      .catch((err: unknown) => setRefusal({ postId, text: err instanceof Error ? err.message : 'Не получилось.' }))
      .then(load)
      .finally(() => setAsking(null));
  };
  return { ask, asking, refusal };
}

function Row({ p, open, ask, busy }: { p: AccountPost; open: () => void; ask: () => void; busy: boolean }) {
  const going = isGoing(p.analysis);
  return (
    <li className="orow">
      <button type="button" className="orow-what" onClick={open}>
        <span className="prow-shot">{p.media && <img src={p.media.url} alt="" loading="lazy" referrerPolicy="no-referrer" />}</span>
        <span>
          <span className="orow-text">{p.text || (p.media ? 'Пост без текста' : 'Пустой пост')}</span>
          <span className="row-meta">
            {new Date(p.postedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {ageLabel(hoursAgo(p.postedAt))} назад
            {p.videoS ? ` · видео ${Math.round(p.videoS)} с` : ''}
            {p.from && ` · из нити ${p.from.threadId}: ${p.from.hero}`}
          </span>
        </span>
      </button>
      {SHOWN.map((m) => {
        const g = p.measures[m.id];
        return (
          <span key={m.id} className={m.id === 'views' ? 'prow-num is-main' : 'prow-num'} data-label={m.name} title={g.gain === null ? undefined : `Прирост ${spanLabel(g.hours ?? 24)}`}>
            {g.now === null ? '—' : fineNumber(g.now)}
            <em>{g.gain ? signed(g.gain) : g.gain === 0 ? '0' : ''}</em>
          </span>
        );
      })}
      {p.rising ? (
        <span className="verdict is-hit" title={risingLine(p.rising)}>
          разгоняется<b>{timesLabel(p.rising.times)}</b>
        </span>
      ) : (
        <Verdict verdict={p.verdict} times={p.times} />
      )}
      <button type="button" className={p.analysis?.state === 'done' ? 'btn' : 'btn btn-solid'} disabled={busy} onClick={going || p.analysis?.state === 'done' ? open : ask}>
        {going ? 'Разбираю…' : p.analysis?.state === 'done' ? 'Разбор готов' : 'Анализировать'}
      </button>
    </li>
  );
}

const PAGE = 30;

function Account({ id, postId, works }: { id: number; postId: string | null; works: boolean }) {
  const [data, setData] = useState<OwnAccountResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [orderKept, setOrder] = useKept('ours-order', 'new');
  const order = ORDERS.find((o) => o.id === orderKept)?.id ?? 'new';
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const load = useCallback(
    () =>
      fetchOwnAccount(id)
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить.')),
    [id],
  );
  useEffect(() => void load(), [load]);
  useRefresh(load, data?.posts.some((p) => isGoing(p.analysis)) ?? false, 60_000);
  const { ask, asking, refusal } = useAnalyse(load);

  if (!data) {
    return (
      <main className="page">
        {error ? (
          <div className="notice notice-error" role="alert">
            <span>Аккаунт не открылся. {error}</span>
            <button type="button" className="btn" onClick={() => go(['ours'])}>
              Ко всем аккаунтам
            </button>
          </div>
        ) : (
          <Loading text="Загружаю…" />
        )}
      </main>
    );
  }
  const { account, posts, picture } = data;
  const post = postId ? posts.find((p) => p.postId === postId) : undefined;

  if (postId) {
    return (
      <main className="page">
        <p className="ours-back">
          <button type="button" className="btn" onClick={() => go(['ours', id])}>
            ‹ Все посты @{account.handle}
          </button>
        </p>
        {post ? <PostPage key={post.postId} post={post} handle={account.handle} ask={() => ask(post.postId)} asking={asking === post.postId} refusal={refusal?.postId === post.postId ? refusal.text : null} /> : <p className="empty">Этого поста здесь нет: он удалён или старше 90 дней.</p>}
      </main>
    );
  }

  const list = ordered(posts, order);
  return (
    <main className="page">
      <p className="ours-back">
        <button type="button" className="btn" onClick={() => go(['ours'])}>
          ‹ Все аккаунты
        </button>
      </p>
      <section className="ours-card">
        <Who a={account} />
        <Trouble a={account} />
        {account.followers.now !== null && <Totals a={account} />}
        {account.posts.month > 0 && <p className="row-hint">{month(account)}</p>}
      </section>
      <Growth growth={data.growth} />
      <div className="views" role="tablist" aria-label="Что показать">
        <button type="button" role="tab" aria-selected={!works} className={works ? 'chip' : 'chip is-on'} onClick={() => go(['ours', id], { stay: true })}>
          посты <b>{posts.length}</b>
        </button>
        <button type="button" role="tab" aria-selected={works} className={works ? 'chip is-on' : 'chip'} onClick={() => go(['ours', id, 'works'], { stay: true })}>
          что работает
        </button>
      </div>
      {works ? (
        <Works picture={picture} accountId={id} />
      ) : (
        <>
      <div className="views ours-orders">
        <FiltersButton
          open={filtersOpen}
          onToggle={() => setFiltersOpen(!filtersOpen)}
          controls="account-filters"
          inForce={order !== 'new' ? [{ label: ORDERS.find((o) => o.id === order)!.label, off: () => setOrder('new') }] : []}
        />
      </div>
      <div id="account-filters" hidden={!filtersOpen}>
        <div className="filters" role="group" aria-label="Порядок">
          {ORDERS.map((o) => (
            <button key={o.id} type="button" className={o.id === order ? 'chip is-on' : 'chip'} aria-pressed={o.id === order} onClick={() => setOrder(o.id)}>
              {o.label}
            </button>
          ))}
        </div>
      </div>
      {refusal && (
        <p className="run-note is-error" role="alert">
          {refusal.text}
        </p>
      )}
      {list.length === 0 ? (
        <p className="empty">{posts.length === 0 ? 'Постов за 90 дней нет.' : 'Таких постов нет.'}</p>
      ) : (
        <ul className="plist orows">
          <li className="orow orow-head" aria-hidden="true">
            <span>Пост</span>
            {SHOWN.map((m) => (
              <span key={m.id}>{m.name}</span>
            ))}
            <span>К обычному</span>
            <span />
          </li>
          {list.slice(0, shown).map((p) => (
            <Row key={p.postId} p={p} busy={asking === p.postId} open={() => go(['ours', id, p.postId])} ask={() => ask(p.postId)} />
          ))}
        </ul>
      )}
      {list.length > shown && (
        <button type="button" className="btn btn-wide" onClick={() => setShown(shown + PAGE)}>
          Показать ещё {Math.min(PAGE, list.length - shown)}
        </button>
      )}
        </>
      )}
    </main>
  );
}

/* ---------- one post ---------- */

function PostPage({ post, handle, ask, asking, refusal }: { post: AccountPost; handle: string; ask: () => void; asking: boolean; refusal: string | null }) {
  const going = isGoing(post.analysis);
  const [whole, setWhole] = useState(false);
  return (
    <>
      <section className="ours-post">
        {post.media && (
          <a href={post.url} target="_blank" rel="noreferrer" className="ours-shot" aria-label="Открыть пост в X">
            <img src={post.media.url} alt="" referrerPolicy="no-referrer" />
          </a>
        )}
        <div>
          <p className="row-meta">
            @{handle} · {new Date(post.postedAt).toLocaleString('ru-RU')} · {ageLabel(hoursAgo(post.postedAt))} назад
            {post.videoS ? ` · видео ${Math.round(post.videoS)} с` : ''}
          </p>
          <Verdict verdict={post.verdict} times={post.times} />
          {post.rising && <p className="run-note">{risingLine(post.rising)}</p>}
          {post.from && (
            <p className="row-meta">
              Текст из панели: {post.from.hero}, нить {post.from.threadId}.{' '}
              <button type="button" className="link-btn" onClick={() => go(['posts', post.from!.candidateId])}>
                Открыть
              </button>
            </p>
          )}
          <p className={whole ? 'window-text ours-text' : 'window-text ours-text is-cut'}>{post.text || 'В посте нет текста.'}</p>
          {post.text.length > 600 && (
            <button type="button" className="ours-more" onClick={() => setWhole(!whole)}>
              {whole ? 'Свернуть текст' : 'Показать весь текст'}
            </button>
          )}
          <div className="ours-buttons">
            <button type="button" className="btn btn-solid" disabled={going || asking} onClick={ask}>
              {going ? 'Разбираю…' : post.analysis?.state === 'done' ? 'Разобрать заново' : 'Анализировать'}
            </button>
            <a className="btn" href={post.url} target="_blank" rel="noreferrer">
              Открыть в X
            </a>
          </div>
        </div>
      </section>
      <dl className="ours-numbers">
        {SHOWN.map((m) => (
          <Number_ key={m.id} name={m.name} grown={post.measures[m.id]} />
        ))}
        <div>
          <dt>
            Темп <Spark values={post.spark} />
          </dt>
          <dd>
            {post.tempoPerHour === null ? '—' : signed(post.tempoPerHour)}
            <small>просмотров в час</small>
          </dd>
        </div>
      </dl>
      {refusal && (
        <p className="run-note is-error" role="alert">
          {refusal}
        </p>
      )}
      {post.analysis?.state === 'error' && !going && <p className="run-note is-error">Разбор не получился. {post.analysis.error}</p>}
      {going && <AnalysisProgress state={post.analysis!} />}
      <Analysis postId={post.postId} at={post.analysis?.state === 'done' ? post.analysis.at : ''} none={!post.analysis} />
    </>
  );
}

export function Ours({ route, rising }: { route: string[]; rising: RisingPost[] }) {
  const id = idOf(route[1]);
  return id === null ? <List rising={rising} /> : <Account key={id} id={id} works={route[2] === 'works'} postId={route[2] && /^\d{5,25}$/.test(route[2]) ? route[2] : null} />;
}
