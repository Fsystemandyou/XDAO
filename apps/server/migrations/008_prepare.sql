-- Stage 6: is the story already on X, the cut clip file, the text of the post.

-- A third kind of work for agents: search X for a hero's name.
alter table collect_tasks
    add column candidate_id int references candidates (id) on delete cascade,
    add column query        text;
alter table collect_tasks drop constraint collect_tasks_kind_check;
alter table collect_tasks drop constraint collect_tasks_check;
alter table collect_tasks
    add constraint collect_tasks_kind_check check (kind in ('read_source', 'remeasure', 'search')),
    add constraint collect_tasks_check check (
        (kind = 'read_source' and source_id is not null) or
        (kind = 'remeasure' and cardinality(post_ids) > 0) or
        (kind = 'search' and candidate_id is not null and query is not null));

-- At most one open search per hero.
create unique index collect_tasks_open_search_idx
    on collect_tasks (candidate_id)
    where kind = 'search' and status in ('queued', 'running');
create index collect_tasks_candidate_idx on collect_tasks (candidate_id, created_at desc) where candidate_id is not null;

-- Posts on X that name a hero of a thread. Kept apart from x_posts: these are
-- not the niche's feed and must not show up as hits.
create table x_mentions (
    candidate_id   int not null references candidates (id) on delete cascade,
    post_id        text not null,
    author_handle  text not null,
    url            text not null,
    text           text not null default '',
    posted_at      timestamptz not null,
    views          bigint,
    same_story     boolean,                       -- null until judged
    judge_attempts int not null default 0,
    first_seen_at  timestamptz not null default now(),
    last_seen_at   timestamptz not null default now(),
    primary key (candidate_id, post_id)
);

alter table candidates
    add column x_checked_at        timestamptz,   -- last finished search on X
    add column post_text           text,
    add column post_text_attempts  int not null default 0;

-- The cut file of a clip.
alter table clips
    add column file_state     text not null default 'none' check (file_state in ('none', 'ready', 'error')),
    add column file_name      text,
    add column file_bytes     bigint,
    add column file_note      text,
    add column file_attempts  int not null default 0,
    add column width          int,
    add column height         int,
    add column duration_s     numeric(7, 2);
