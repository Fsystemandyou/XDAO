-- Stage 2: collection. Tasks for collector agents and the settings they need.

alter table sources
    add column interval_minutes  int not null default 30,   -- how often to read the source
    add column last_planned_at   timestamptz,
    add column created_at        timestamptz not null default now();

alter table accounts
    add column status_changed_at  timestamptz not null default now();

-- Work for collector agents. A plain table instead of an external queue:
-- an agent claims a row with FOR UPDATE SKIP LOCKED, and the panel can show
-- what every agent is doing.
create table collect_tasks (
    id           bigserial primary key,
    niche_id     int not null references niches (id) on delete cascade,
    kind         text not null check (kind in ('read_source', 'remeasure')),
    source_id    int references sources (id) on delete cascade,
    post_ids     text[] not null default '{}',
    status       text not null default 'queued'
                 check (status in ('queued', 'running', 'done', 'failed')),
    account_id   int references accounts (id) on delete set null,
    attempts     int not null default 0,
    posts_found  int,
    error        text,
    created_at   timestamptz not null default now(),
    started_at   timestamptz,
    finished_at  timestamptz,
    check ((kind = 'read_source' and source_id is not null) or
           (kind = 'remeasure' and cardinality(post_ids) > 0))
);
create index collect_tasks_queue_idx on collect_tasks (niche_id, status, created_at);
create index collect_tasks_account_idx on collect_tasks (account_id, started_at desc);

-- At most one open read task per source.
create unique index collect_tasks_open_source_idx
    on collect_tasks (source_id)
    where kind = 'read_source' and status in ('queued', 'running');
