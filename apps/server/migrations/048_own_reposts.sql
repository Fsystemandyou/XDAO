-- What the team's accounts repost. A day with reposts only is still a day without a post of its own, but it is not silence.
create table own_reposts (
    -- The repost itself, as X numbers it.
    id              text primary key,
    account_id      int not null references own_accounts (id) on delete cascade,
    original_id     text,
    original_handle text,
    reposted_at     timestamptz not null,
    seen_at         timestamptz not null default now()
);
create index own_reposts_account on own_reposts (account_id, reposted_at desc);
