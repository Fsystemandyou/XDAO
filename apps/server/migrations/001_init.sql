-- X DAO, initial schema.
-- Applied once by `npm run migrate`; the runner wraps each file in a transaction.

create extension if not exists pg_trgm;

-- A niche is one topic the team posts in, with its own thresholds.
create table niches (
    id                  serial primary key,
    slug                text not null unique,
    name                text not null,
    min_views           bigint not null default 600000,  -- a post above this is a "залёт"
    window_hours        int not null default 30,         -- how far back the feed looks
    repeat_window_days  int not null default 30,         -- "the niche posted this hero recently"
    min_story_year      int not null default 2000,       -- older stories are dropped
    created_at          timestamptz not null default now()
);

create table categories (
    id          serial primary key,
    niche_id    int not null references niches (id) on delete cascade,
    slug        text not null,
    name        text not null,
    tone        text not null default 'cool' check (tone in ('warm', 'cool')),
    sort_order  int not null default 0,
    unique (niche_id, slug)
);

-- X accounts used by collector agents. No passwords here: sessions live in
-- per-account browser profiles on the server.
create table accounts (
    id            serial primary key,
    niche_id      int references niches (id) on delete set null,
    handle        text not null unique,
    status        text not null default 'logged_out'
                  check (status in ('active', 'paused', 'logged_out', 'limited')),
    last_seen_at  timestamptz,
    note          text,
    created_at    timestamptz not null default now()
);

-- What the collectors read: niche accounts, lists, search queries.
create table sources (
    id        serial primary key,
    niche_id  int not null references niches (id) on delete cascade,
    kind      text not null check (kind in ('account', 'list', 'search')),
    value     text not null,
    active    boolean not null default true,
    unique (niche_id, kind, value)
);

create table heroes (
    id           serial primary key,
    name         text not null,
    name_norm    text not null,          -- normalizeName() from @xdao/shared
    wikidata_id  text unique,
    descriptor   text,
    birth_year   int,
    has_wiki     boolean not null default false,
    image_url    text,
    created_at   timestamptz not null default now()
);
create index heroes_name_norm_idx on heroes (name_norm);
create index heroes_name_norm_trgm_idx on heroes using gin (name_norm gin_trgm_ops);

-- Posts seen on X. origin = 'feed' for other people's posts, 'own' for posts
-- the team published from a thread.
create table x_posts (
    id              text primary key,    -- X post id, kept as text (64-bit)
    niche_id        int not null references niches (id),
    origin          text not null default 'feed' check (origin in ('feed', 'own')),
    author_handle   text not null,
    url             text not null,
    text            text not null default '',
    posted_at       timestamptz not null,
    hero_id         int references heroes (id) on delete set null,
    category_id     int references categories (id) on delete set null,
    involves_minor  boolean not null default false,
    collected_by    int references accounts (id) on delete set null,
    first_seen_at   timestamptz not null default now()
);
create index x_posts_niche_posted_idx on x_posts (niche_id, posted_at desc);
create index x_posts_hero_idx on x_posts (hero_id);

-- Repeated measurements of one post. Tempo is the difference between them.
create table post_metrics (
    post_id      text not null references x_posts (id) on delete cascade,
    measured_at  timestamptz not null default now(),
    views        bigint not null,
    likes        bigint,
    reposts      bigint,
    replies      bigint,
    primary key (post_id, measured_at)
);

-- One run of "Продолжить нить".
create table threads (
    id              serial primary key,
    niche_id        int not null references niches (id),
    source_post_id  text references x_posts (id) on delete set null,
    source_url      text,
    mode            text not null default 'similar_plot' check (mode in ('similar_plot', 'same_hero')),
    status          text not null default 'queued'
                    check (status in ('queued', 'analyzing', 'searching', 'filtering',
                                      'clipping', 'done', 'partial', 'failed')),
    round           int not null default 0,
    started_at      timestamptz,
    deadline_at     timestamptz,
    finished_at     timestamptz,
    created_at      timestamptz not null default now()
);
create index threads_source_post_idx on threads (source_post_id);
create index threads_niche_status_idx on threads (niche_id, status);

-- Step 2: why the source post took off.
create table plot_analyses (
    thread_id        int primary key references threads (id) on delete cascade,
    plot             text not null,
    shock_type       text,
    antagonist       text,
    hero_role        text,
    search_template  text,
    must_have        jsonb not null default '[]'::jsonb,
    model            text,
    created_at       timestamptz not null default now()
);

-- Step 3 and 4: heroes found by search agents and what the filters decided.
create table candidates (
    id             serial primary key,
    thread_id      int not null references threads (id) on delete cascade,
    hero_id        int references heroes (id) on delete set null,
    name           text not null,
    story          text not null,
    year_public    int,
    counterpart    text,
    round          int not null default 1,
    period         text,
    status         text not null default 'found'
                   check (status in ('found', 'accepted', 'rejected', 'manual')),
    reject_reason  text,
    fame_score     numeric,
    created_at     timestamptz not null default now()
);
create index candidates_thread_idx on candidates (thread_id);

create table candidate_sources (
    id            serial primary key,
    candidate_id  int not null references candidates (id) on delete cascade,
    url           text not null,
    title         text,
    published_on  date
);

-- Step 5: the clip with the right moment.
create table clips (
    id               serial primary key,
    candidate_id     int not null references candidates (id) on delete cascade,
    youtube_id       text not null,
    title            text,
    channel          text,
    start_s          int,
    end_s            int,
    speaker          text not null default 'unknown'
                     check (speaker in ('hero', 'counterpart', 'narrator', 'unknown')),
    is_live_footage  boolean,
    quality          text,
    verdict          text check (verdict in ('ok', 'rejected')),
    reason           text,
    created_at       timestamptz not null default now()
);

-- Posts the team published from a thread: gives "продолжений N · лучшее X".
create table thread_posts (
    thread_id  int not null references threads (id) on delete cascade,
    post_id    text not null references x_posts (id) on delete cascade,
    primary key (thread_id, post_id)
);

-- Every model call, for quota tracking and cost.
create table llm_calls (
    id              bigserial primary key,
    thread_id       int references threads (id) on delete set null,
    provider        text not null,
    model           text not null,
    purpose         text not null,
    input_tokens    int,
    output_tokens   int,
    search_queries  int,
    cost_usd        numeric(10, 4),
    status          text not null default 'ok',
    error           text,
    created_at      timestamptz not null default now()
);
create index llm_calls_created_idx on llm_calls (provider, created_at);
