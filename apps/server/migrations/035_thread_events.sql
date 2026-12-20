-- What a thread does, step by step: shown in the "Поиск героев" window while it runs.
create table if not exists thread_events (
    id         bigserial primary key,
    thread_id  int not null references threads (id) on delete cascade,
    at         timestamptz not null default now(),
    kind       text not null check (kind in ('step', 'info', 'good', 'drop', 'wait')),
    text       text not null
);
create index if not exists thread_events_thread_idx on thread_events (thread_id, id);
