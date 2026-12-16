import { accountStatusHint, agoLabel, type AccountInfo, type CollectOverview, type SourceKind } from '@xdao/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { addAccount, addSource, fetchOverview, setAccountPaused, setSourceActive } from './api';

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
        <h1>Мои аккаунты</h1>
        {data && (
          <p className="title-count">
            постов за сутки: <b>{data.postsLast24h}</b> · в очереди: <b>{data.queue.queued}</b> · выполняется:{' '}
            <b>{data.queue.running}</b> · готово за сутки: <b>{data.queue.done24h}</b> · не удалось:{' '}
            <b>{data.queue.failed24h}</b>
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
        </>
      )}

      {!data && !loadError && <p className="empty">Загружаю…</p>}
    </main>
  );
}
