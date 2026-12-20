import { accountStatusHint, agoLabel, collectorAdvice, collectorLine, collectorTrouble, countWord, fineNumber, type AccountInfo, type CollectorState, type DeliverySum, type CollectOverview, type SourceKind } from '@xdao/shared';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { addAccount, addSource, fetchOverview, setAccountPaused, setSourceActive } from './api';
import { Loading } from './Logo';
import { ParserStats } from './ParserStats';
import { VideoKey } from './VideoKey';
import { useRefresh } from './Writing';

const STATUS_LABEL: Record<AccountInfo['status'], string> = {
  active: 'работает',
  paused: 'пауза',
  logged_out: 'нужен вход',
  limited: 'ограничен',
  suspended: 'заблокирован',
};

const KIND_LABEL: Record<SourceKind, string> = {
  account: 'аккаунт',
  list: 'список',
  search: 'поиск',
};

const TASK_STATUS: Record<NonNullable<AccountInfo['lastTask']>['status'], string> = {
  queued: 'в очереди',
  running: 'выполняется',
  done: 'готово',
  failed: 'не удалось',
};

function sourceLabel(kind: SourceKind, value: string): string {
  return kind === 'account' ? `@${value}` : value;
}

const when = (at: string) => new Date(at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const files = (n: number) => `${n} ${countWord(n, ['файл', 'файла', 'файлов'])}`;
const hour = (at: string) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Why new posts were not taken, as far as it was counted. */
function Reasons({ s, rule }: { s: DeliverySum; rule: CollectorState['rule'] }) {
  if (s.filtered === 0) return <small>всё взято</small>;
  if (s.old === null || s.few === null) return <small>старше {rule.maxAgeDays} суток или меньше {fineNumber(rule.minViews)} просмотров</small>;
  return <small>{[s.old > 0 ? `старых: ${fineNumber(s.old)}` : '', s.few > 0 ? `мало просмотров: ${fineNumber(s.few)}` : ''].filter(Boolean).join(', ')}</small>;
}

const SOURCES_SHOWN = 8;

/** The outside collector: its last go, the day, and which sources are worth reading. */
function Collector({ c }: { c: CollectorState }) {
  const [all, setAll] = useState(false);
  const { run, day, sources, rule } = c;
  if (!run) return null;
  const advice = collectorAdvice(c);
  const shown = all ? sources : sources.slice(0, SOURCES_SHOWN);
  const cells = (s: DeliverySum) => [
    { name: 'Постов в файлах', value: s.posts, note: files(s.files) as ReactNode },
    { name: 'Новых взято', value: s.created, note: s.posts > 0 ? `${Math.round((s.created / s.posts) * 100)} % от всех` : '—' },
    { name: 'Перемерено', value: s.remeasured, note: 'знакомые посты, новые цифры' },
    { name: 'Не взято', value: s.filtered, note: <Reasons s={s} rule={rule} /> },
  ];
  return (
    <section className="block">
      <h2 className="block-title">Сборщик</h2>
      {[
        { title: `Последний заход: ${when(run.from)}${hour(run.from) === hour(run.to) ? '' : ` – ${hour(run.to)}`}`, sum: run },
        { title: 'За сутки', sum: day },
      ].map(({ title, sum }) => (
        <div key={title} className="collector-part">
          <p className="foot-label">{title}</p>
          <dl className="ours-numbers collector-numbers">
            {cells(sum).map((n) => (
              <div key={n.name}>
                <dt>{n.name}</dt>
                <dd>
                  {fineNumber(n.value)}
                  {typeof n.note === 'string' ? <small>{n.note}</small> : n.note}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {advice.length > 0 && (
        <div className="collector-advice">
          <p className="foot-label">Что поменять в сборщике</p>
          <ul>
            {advice.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="block-note">
        Панель берёт новый пост, если он не старше {rule.maxAgeDays} суток и набрал от {fineNumber(rule.minViews)} просмотров.
      </p>
      {sources.length > 0 && (
        <>
          <p className="foot-label">Откуда посты за двое суток</p>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  {['Источник', 'О чём пишет', 'Последний файл', 'Постов', 'Новых', 'Перемерено', 'Не взято'].map((h, i) => (
                    <th key={h} scope="col" className={i > 2 ? 'num' : undefined}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.source}>
                    <th scope="row">{s.source}</th>
                    <td title={s.niche?.basis}>{s.niche?.name ?? (s.source.startsWith('@') ? 'мало постов' : '—')}</td>
                    <td>{agoLabel(s.lastAt)}</td>
                    {[s.posts, s.created, s.remeasured].map((n, i) => (
                      <td key={i} className="num">
                        {fineNumber(n)}
                      </td>
                    ))}
                    <td className="num" title={s.filtered > 0 && s.old !== null ? `старых: ${s.old}, мало просмотров: ${s.few}` : undefined}>
                      {s.filtered > 0 && s.old !== null && <small className="table-why">{s.old >= s.filtered / 2 ? 'старые' : 'мало просмотров'}</small>} {fineNumber(s.filtered)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {sources.length > SOURCES_SHOWN && (
            <button type="button" className="quiet-btn" onClick={() => setAll(!all)}>
              {all ? 'Свернуть' : `Все источники: ${sources.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** What works behind the panel and would otherwise fail in silence. */
function State({ state, collector, onChange }: { state: CollectOverview['state']; collector: CollectorState; onChange: () => void }) {
  const DAY_MS = 24 * 3_600_000;
  // A copy is made every six hours.
  const late = (at: string | null) => at === null || Date.now() - Date.parse(at) > 0.5 * DAY_MS;
  const rows = [
    { name: 'Диспетчер', ok: state.dispatcher !== false, text: state.dispatcher === null ? 'состояние неизвестно' : state.dispatcher ? 'работает' : 'не работает: посты не принимаются, нити не идут' },
    { name: 'Сборщик', ok: ['partly', null].includes(collectorTrouble(collector)), warn: collectorTrouble(collector) === 'partly', text: collectorLine(collector) },
    {
      name: 'ИИ',
      ok: state.ai.failedSince < 3,
      text: `${state.ai.answeredAt ? `отвечал ${agoLabel(state.ai.answeredAt)}` : 'ещё не отвечал'}${state.ai.failedSince >= 3 ? `, с тех пор неудач: ${state.ai.failedSince}` : ''}`,
    },
    ...(state.recordOnly ? [{ name: 'Клипы', ok: true, text: 'скачиваете или снимаете вы: сервер ролики ищет, но не качает. Вернуть скачивание: YOUTUBE_DOWNLOADS=on в .env' }] : []),
    ...(state.recordOnly && state.canWatch ? [{ name: 'Таймкоды', ok: true, text: 'ИИ смотрит ролики и называет отрезок, ключ Gemini на месте' }] : []),
    // The usual reason why clips wait: said here as well, not only inside a thread.
    ...(state.youtubeRestUntil && Date.parse(state.youtubeRestUntil) > Date.now()
      ? [{ name: 'YouTube', ok: false, text: `не отдаёт ролики серверу, панель попробует снова в ${new Date(state.youtubeRestUntil).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}. Ролик можно дать своим файлом` }]
      : []),
    { name: 'Поиск на YouTube', ok: true, text: state.youtubeKey ? 'по ключу API, YouTube видит меньше запросов' : 'без ключа API, через yt-dlp. Ключ ставится в .env: YOUTUBE_API_KEY' },
    ...(state.clipsWaiting > 0 ? [{ name: 'Клипы', ok: false, text: `ещё не скачалось ${state.clipsWaiting}, панель пробует дальше сама` }] : []),
    { name: 'Копия базы на сервере', ok: !late(state.backupAt), text: state.backupAt ? agoLabel(state.backupAt) : 'ещё не делалась' },
    { name: 'Копия в закрытом GitHub', ok: state.offsiteOn && !late(state.offsiteAt), text: !state.offsiteOn ? 'выключена' : state.offsiteAt ? agoLabel(state.offsiteAt) : 'ещё не отправлялась' },
  ];
  return (
    <section className="block">
      <h2 className="block-title">Состояние</h2>
      <div className="facts">
        {rows.map((r) => (
          <span key={r.name} className={'warn' in r && r.warn ? 'fact fact-warn' : r.ok ? 'fact fact-ours' : 'fact fact-alert'}>
            {r.name}: {r.text}
          </span>
        ))}
      </div>
      {state.recordOnly && <VideoKey onChange={onChange} has={state.canWatch} />}
    </section>
  );
}

/** The files with posts: whether they come, and what is in them. */
function Intake({ intake }: { intake: CollectOverview['intake'] }) {
  const { files, fresh48h, old48h } = intake;
  const last = files[0];
  return (
    <section className="block">
      <h2 className="block-title">Файлы с постами</h2>
      <p className="block-note">
        {last ? `Последний файл пришёл ${agoLabel(last.receivedAt)}.` : 'Файлов ещё не было.'}
        {fresh48h > 0 && ` За двое суток новых постов: ${fresh48h}${old48h > 0 ? `, из них ${old48h} уже были старше срока и залётом стать не могли` : ''}.`}
      </p>
      {files.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              {['Пришёл', 'Откуда', 'Постов', 'Новых', 'Отсеяно', 'Замеров', 'Без картинки', 'Обрезан текст'].map((h, i) => (
                <th key={h} scope="col" className={i > 1 ? 'num' : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.receivedAt}>
                <th scope="row">{when(f.receivedAt)}</th>
                <td>{f.source}</td>
                {f.broken ? (
                  <td colSpan={6}>не прочитан: {f.broken}</td>
                ) : (
                  [f.posts, f.created ?? '—', f.filtered, f.measured ?? '—', f.noPicture, f.textCut].map((n, i) => (
                    <td key={i} className="num">
                      {n}
                    </td>
                  ))
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function Accounts() {
  const [data, setData] = useState<CollectOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [handle, setHandle] = useState('');
  const [kind, setKind] = useState<SourceKind>('account');
  const [value, setValue] = useState('');
  const [every, setEvery] = useState(30);

  const load = useCallback(() => {
    return fetchOverview()
      .then((d) => {
        setData(d);
        setLoadError(null);
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить.'));
  }, []);

  // Agents change state on their own, so the tab refreshes itself.
  useEffect(() => void load(), [load]);
  useRefresh(load, false);

  /** Runs an action, shows the server's refusal if there is one, then reloads. */
  const run = async (action: Promise<string | null>, onDone?: () => void) => {
    try {
      const refusal = await action;
      setMessage(refusal);
      if (!refusal) onDone?.();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Действие не выполнено.');
    }
    load();
  };

  const submitAccount = (e: FormEvent) => {
    e.preventDefault();
    void run(addAccount(handle), () => setHandle(''));
  };
  const submitSource = (e: FormEvent) => {
    e.preventDefault();
    void run(addSource(kind, value, every), () => setValue(''));
  };

  return (
    <main className="page">
      <div className="title-row">
        <h1>Сбор</h1>
        {data && (
          <p className="title-count">
            новых постов за сутки: <b>{data.postsLast24h}</b>
          </p>
        )}
      </div>

      {loadError && (
        <div className="notice notice-error" role="alert">
          <span>Данные не загрузились. {loadError}</span>
          <button type="button" className="btn" onClick={load}>
            Загрузить снова
          </button>
        </div>
      )}
      {message && (
        <div className="notice notice-error" role="alert">
          <span>{message}</span>
          <button type="button" className="btn" onClick={() => setMessage(null)}>
            Понятно
          </button>
        </div>
      )}

      {data && (
        <>
          <State state={data.state} collector={data.intake.collector} onChange={() => void load()} />
          <Collector c={data.intake.collector} />
          <ParserStats />
          <Intake intake={data.intake} />
          {/* Folded while posts come as files: the panel's own agents are then not used. */}
          <details className="folded" open={data.accounts.some((a) => a.status === 'active') || undefined}>
          <summary>Аккаунты-сборщики и источники панели (сейчас посты приходят файлами)</summary>
          <section className="block" aria-labelledby="accounts-title">
            <h2 id="accounts-title" className="block-title">
              Аккаунты-сборщики
            </h2>
            <p className="block-note">
              Один аккаунт — один агент. Пароль панель не знает и не хранит: вход делается вручную в окне браузера на
              сервере.
            </p>

            {data.accounts.length > 0 ? (
              <div className="rows">
                {data.accounts.map((a) => (
                  <div key={a.id} className="row">
                    <div className="row-main">
                      <span className="row-name">@{a.handle}</span>
                      <span className={`state state-${a.status}`}>{STATUS_LABEL[a.status]}</span>
                    </div>
                    <p className="row-hint">
                      {a.note ? `${a.note} ` : ''}
                      {accountStatusHint(a.status, a.handle)}
                    </p>
                    <p className="row-meta">
                      {a.lastSeenAt ? `последняя работа: ${agoLabel(a.lastSeenAt)}` : 'ещё не работал'}
                      {a.lastTask && (
                        <>
                          {' · '}
                          {a.lastTask.target}: {TASK_STATUS[a.lastTask.status]}
                          {a.lastTask.postsFound !== null && `, постов ${a.lastTask.postsFound}`}
                          {a.lastTask.error && `, ошибка: ${a.lastTask.error}`}
                        </>
                      )}
                    </p>
                    <div className="row-actions">
                      {a.status === 'active' && (
                        <button type="button" className="btn" onClick={() => void run(setAccountPaused(a.id, true))}>
                          Пауза
                        </button>
                      )}
                      {(a.status === 'paused' || a.status === 'limited') && (
                        <button type="button" className="btn" onClick={() => void run(setAccountPaused(a.id, false))}>
                          Возобновить
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty">Аккаунтов пока нет. Добавьте первый ниже.</p>
            )}

            <form className="inline-form" onSubmit={submitAccount}>
              <label>
                <span>Имя аккаунта X</span>
                <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@name" spellCheck={false} />
              </label>
              <button type="submit" className="btn btn-solid" disabled={!handle.trim()}>
                Добавить аккаунт
              </button>
            </form>
          </section>

          <section className="block" aria-labelledby="sources-title">
            <h2 id="sources-title" className="block-title">
              Источники ниши
            </h2>
            <p className="block-note">
              Что читают агенты: аккаунты, списки и поисковые запросы X. Посты из них попадают в ленту залётов.
            </p>

            {data.sources.length > 0 ? (
              <div className="rows">
                {data.sources.map((s) => (
                  <div key={s.id} className={s.active ? 'row' : 'row is-off'}>
                    <div className="row-main">
                      <span className="row-kind">{KIND_LABEL[s.kind]}</span>
                      <span className="row-name">{sourceLabel(s.kind, s.value)}</span>
                    </div>
                    <p className="row-meta">
                      каждые {s.intervalMinutes} мин ·{' '}
                      {s.lastPlannedAt ? `последнее чтение поставлено ${agoLabel(s.lastPlannedAt)}` : 'ещё не читался'}
                    </p>
                    <div className="row-actions">
                      <button type="button" className="btn" onClick={() => void run(setSourceActive(s.id, !s.active))}>
                        {s.active ? 'Выключить' : 'Включить'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty">Источников пока нет. Без них агентам нечего читать: добавьте хотя бы один.</p>
            )}

            <form className="inline-form" onSubmit={submitSource}>
              <label>
                <span>Тип</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as SourceKind)}>
                  <option value="account">аккаунт</option>
                  <option value="list">список</option>
                  <option value="search">поиск</option>
                </select>
              </label>
              <label className="grow">
                <span>{kind === 'account' ? 'Имя аккаунта' : kind === 'list' ? 'Ссылка на список или его номер' : 'Запрос'}</span>
                <input value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
              </label>
              <label>
                <span>Читать каждые, мин</span>
                <input
                  type="number"
                  min={10}
                  max={1440}
                  value={every}
                  onChange={(e) => setEvery(Number(e.target.value))}
                />
              </label>
              <button type="submit" className="btn btn-solid" disabled={!value.trim() || every < 10}>
                Добавить источник
              </button>
            </form>
          </section>
          </details>
        </>
      )}

      {!data && !loadError && <Loading text="Загружаю…" />}
    </main>
  );
}
