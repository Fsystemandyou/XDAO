import { agoLabel, countWord, fineNumber, type ParserMore, type ParserPosts, type ParserState } from '@xdao/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { fetchParser, fetchParserMore, fetchParserPosts } from './api';

function Bars({ rows }: { rows: { name: string; value: number }[] }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="parser-bars">
      {rows.map((r) => (
        <div key={r.name}>
          <span>{r.name}</span>
          <i>
            <b style={{ width: `${(r.value / most) * 100}%` }} />
          </i>
          <em>{fineNumber(r.value)}</em>
        </div>
      ))}
    </div>
  );
}

function Posts({ accounts }: { accounts: string[] }) {
  const [typed, setTyped] = useState('');
  const [ask, setAsk] = useState({ q: '', account: '', page: 1 });
  const [got, setGot] = useState<ParserPosts | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setProblem(null);
    fetchParserPosts(ask.q, ask.account, ask.page).then(
      (d) => !gone && setGot(d),
      (err: unknown) => !gone && setProblem(err instanceof Error ? err.message : 'Посты не загрузились.'),
    );
    return () => {
      gone = true;
    };
  }, [ask]);
  const find = (e: FormEvent) => {
    e.preventDefault();
    setAsk((a) => ({ ...a, q: typed.trim(), page: 1 }));
  };
  return (
    <>
      <form className="inline-form" onSubmit={find}>
        <label className="grow">
          <span>Слова в посте</span>
          <input value={typed} maxLength={200} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <label>
          <span>Аккаунт</span>
          <select value={ask.account} onChange={(e) => setAsk((a) => ({ ...a, account: e.target.value, page: 1 }))}>
            <option value="">все</option>
            {accounts.map((a) => (
              <option key={a} value={a}>
                @{a}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn">
          Найти
        </button>
      </form>
      {problem && <p className="run-note is-error">{problem}</p>}
      {!got && !problem && <p className="empty">Загружаю…</p>}
      {got && (
        <>
          <p className="block-note">Записей: {fineNumber(got.total)}. Пост записан столько раз, сколько дней его читали.</p>
          <div className="parser-list">
            <table className="table">
              <thead>
                <tr>
                  {['Аккаунт', 'Пост', 'Просмотры', 'Лайки', 'Вышел'].map((h, i) => (
                    <th key={h} scope="col" className={i === 2 || i === 3 ? 'num' : undefined}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {got.posts.map((p, i) => (
                  <tr key={i}>
                    <th scope="row">@{p.account}</th>
                    <td className="parser-text">
                      {p.text || '—'}{' '}
                      {p.url && (
                        <a href={p.url} target="_blank" rel="noreferrer">
                          в X
                        </a>
                      )}
                    </td>
                    <td className="num">{fineNumber(p.views)}</td>
                    <td className="num">{fineNumber(p.likes)}</td>
                    <td>{p.at ? agoLabel(p.at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {got.pages > 1 && (
            <div className="parser-pages">
              <button type="button" className="btn" disabled={ask.page <= 1} onClick={() => setAsk((a) => ({ ...a, page: a.page - 1 }))}>
                Назад
              </button>
              <span>
                {got.page} из {got.pages}
              </span>
              <button type="button" className="btn" disabled={ask.page >= got.pages} onClick={() => setAsk((a) => ({ ...a, page: a.page + 1 }))}>
                Дальше
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const EMPTY_MANY = 5;

/** What the parser has gathered: the part of the tab "Сбор" that looks into its own data, not only into its files. */
export function ParserStats() {
  const [p, setP] = useState<ParserState | null>(null);
  const [m, setM] = useState<ParserMore | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [posts, setPosts] = useState(false);
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const state = await fetchParser();
        if (gone || !state) return;
        setP(state);
        if (state.problem) return;
        const more = await fetchParserMore();
        if (!gone) setM(more);
      } catch (err) {
        if (!gone) setProblem(err instanceof Error ? err.message : 'Данные парсера не загрузились.');
      }
    })();
    return () => {
      gone = true;
    };
  }, []);

  // No parser is connected: the files above say all there is.
  if (!p && !problem) return null;
  const said = problem ?? p?.problem;
  const top = [...(p?.accounts ?? [])].filter((a) => a.total).sort((a, b) => b.total! - a.total!);
  const idle = (p?.accounts ?? []).filter((a) => a.empty >= EMPTY_MANY).sort((a, b) => b.empty - a.empty);

  return (
    <section className="block parser" aria-labelledby="gathered-title">
      <h2 id="gathered-title" className="block-title">
        Что собрал парсер
      </h2>
      {said && <p className="run-note is-error">{said}</p>}
      {!said && !m && <p className="empty">Загружаю…</p>}
      {p && m && (
        <>
          <div className="parser-charts">
            <div>
              <p className="foot-label">Записей по дням</p>
              <Bars rows={m.days.slice(-14).map((d) => ({ name: d.date.split('-').reverse().slice(0, 2).join('.'), value: d.posts }))} />
            </div>
            <div>
              <p className="foot-label">Кто принёс больше новых постов</p>
              <Bars rows={top.slice(0, 10).map((a) => ({ name: `@${a.name}`, value: a.total ?? 0 }))} />
            </div>
          </div>
          {idle.length > 0 && (
            <details className="folded">
              <summary>
                Ничего нового {EMPTY_MANY} и больше заходов подряд: {idle.length} {countWord(idle.length, ['аккаунт', 'аккаунта', 'аккаунтов'])}
              </summary>
              <p className="block-note">{idle.map((a) => `@${a.name} (${a.empty})`).join(', ')}</p>
            </details>
          )}
          {m.alerts.length > 0 && (
            <details className="folded">
              <summary>Посты с вашими словами: последние {m.alerts.length}</summary>
              <div className="parser-list">
                <table className="table">
                  <tbody>
                    {m.alerts.map((a, i) => (
                      <tr key={i}>
                        <th scope="row">@{a.account}</th>
                        <td>{a.words.join(', ')}</td>
                        <td className="parser-text">{a.text}</td>
                        <td>{a.at ? agoLabel(a.at) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          {/* Looked for only when opened: the parser reads all its files for it. */}
          <details className="folded" onToggle={(e) => e.currentTarget.open && setPosts(true)}>
            <summary>Все собранные посты, поиск по ним</summary>
            {posts && <Posts accounts={p.accounts.map((a) => a.name)} />}
          </details>
        </>
      )}
    </section>
  );
}
