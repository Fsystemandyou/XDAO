import { accountStatusHint, agoLabel, type AccountInfo, type CollectOverview, type SourceKind } from '@xdao/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { addAccount, addSource, fetchOverview, setAccountPaused, setSourceActive } from './api';
import { Loading } from './Logo';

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

/** What works behind the panel and would otherwise fail in silence. */
function State({ state }: { state: CollectOverview['state'] }) {
  const DAY_MS = 24 * 3_600_000;
  // A copy is made every six hours.
  const late = (at: string | null) => at === null || Date.now() - Date.parse(at) > 0.5 * DAY_MS;
  const rows = [
    { name: 'Диспетчер', ok: state.dispatcher !== false, text: state.dispatcher === null ? 'состояние неизвестно' : state.dispatcher ? 'работает' : 'не работает: посты не принимаются, нити не идут' },
    {
      name: 'ИИ',
      ok: state.ai.failedSince < 3,
      text: `${state.ai.answeredAt ? `отвечал ${agoLabel(state.ai.answeredAt)}` : 'ещё не отвечал'}${state.ai.failedSince >= 3 ? `, с тех пор неудач: ${state.ai.failedSince}` : ''}`,
    },
    ...(state.clipsWaiting > 0 ? [{ name: 'Клипы', ok: false, text: `ещё не скачалось ${state.clipsWaiting}, панель пробует дальше сама` }] : []),
    { name: 'Копия базы на сервере', ok: !late(state.backupAt), text: state.backupAt ? agoLabel(state.backupAt) : 'ещё не делалась' },
    { name: 'Копия в закрытом GitHub', ok: state.offsiteOn && !late(state.offsiteAt), text: !state.offsiteOn ? 'выключена' : state.offsiteAt ? agoLabel(state.offsiteAt) : 'ещё не отправлялась' },
  ];
  return (
    <section className="block">
      <h2 className="block-title">Состояние</h2>
      <div className="facts">
        {rows.map((r) => (
          <span key={r.name} className={r.ok ? 'fact fact-ours' : 'fact fact-alert'}>
            {r.name}: {r.text}
          </span>
        ))}
      </div>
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
              {['Пришёл', 'Постов', 'Новых', 'Замеров', 'Без картинки', 'Обрезан текст'].map((h, i) => (
                <th key={h} scope="col" className={i > 0 ? 'num' : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.receivedAt}>
                <th scope="row">{when(f.receivedAt)}</th>
                {f.broken ? (
                  <td colSpan={5}>не прочитан: {f.broken}</td>
                ) : (
                  [f.posts, f.created ?? '—', f.measured ?? '—', f.noPicture, f.textCut].map((n, i) => (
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
    fetchOverview()
      .then((d) => {
        setData(d);
        setLoadError(null);
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить.'));
  }, []);

  // Agents change state on their own, so the tab refreshes itself.
  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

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
          <State state={data.state} />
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
