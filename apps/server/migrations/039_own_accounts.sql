-- The accounts the team publishes from: what they gather, and why one post went and another did not.
create table own_accounts (
    id         serial primary key,
    niche_id   int not null references niches (id) on delete cascade,
    handle     text not null,
    name       text,
    avatar_url text,
    -- new: added, not read yet. missing: X does not show it (deleted, renamed or closed by X).
    state      text not null default 'new' check (state in ('new', 'active', 'closed', 'missing')),
    misses     int not null default 0,
    -- Why the last reading failed; null after a good one.
    trouble    text,
    added_at   timestamptz not null default now(),
    -- Taken off the list. What was gathered stays, so that adding the account again brings its history back.
    removed_at timestamptz,
    read_at    timestamptz,
    tried_at   timestamptz,
    -- When the posts of the whole month were read, not only the newest twenty.
    deep_at    timestamptz
);
create unique index own_accounts_handle on own_accounts (niche_id, lower(handle));

create table own_account_metrics (
    account_id  int not null references own_accounts (id) on delete cascade,
    measured_at timestamptz not null default now(),
    followers   bigint not null,
    posts       bigint,
    primary key (account_id, measured_at)
);

alter table post_metrics add column quotes bigint, add column bookmarks bigint;

alter table x_posts
    add column own_account_id int references own_accounts (id) on delete set null,
    add column video_s real;
create index x_posts_own_account on x_posts (own_account_id, posted_at desc) where own_account_id is not null;

create table post_analyses (
    id          bigserial primary key,
    post_id     text not null references x_posts (id) on delete cascade,
    state       text not null default 'queued' check (state in ('queued', 'running', 'done', 'error')),
    step        int not null default 0,
    resumed     int not null default 0,
    error       text,
    result      jsonb,
    created_at  timestamptz not null default now(),
    started_at  timestamptz,
    finished_at timestamptz
);
create unique index post_analyses_open on post_analyses (post_id) where state in ('queued', 'running');
create index post_analyses_post on post_analyses (post_id, id desc);
