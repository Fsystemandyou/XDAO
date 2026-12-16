-- Writing by hand, hero by hero: the style, the collected facts, the remarks of the fact check,
-- and a small queue of what the operator asked for (write, edit, cut the clip anew).
alter table niches
    add column post_style text not null default 'C' check (post_style in ('A', 'B', 'C', 'own')),
    add column post_long  boolean not null default true,
    add column own_style  text not null default '';

alter table candidates
    add column dossier      jsonb,          -- facts and quotes with their links; kept, so another style costs no new web search
    add column post_remarks jsonb not null default '[]'::jsonb,
    add column post_prev    text,           -- the text before the last change, for "вернуть прежний"
    add column youtube_max  bigint,
    add column youtube_at   timestamptz;

create table post_jobs (
    id            serial primary key,
    candidate_id  int not null references candidates (id) on delete cascade,
    kind          text not null check (kind in ('write', 'edit', 'trim')),
    state         text not null default 'queued' check (state in ('queued', 'running', 'done', 'error', 'cancelled')),
    step          int not null default 0,
    style         text,
    long          boolean,
    instruction   text,
    clip_id       int references clips (id) on delete cascade,
    start_s       int,
    end_s         int,
    error         text,
    created_at    timestamptz not null default now(),
    started_at    timestamptz,
    finished_at   timestamptz
);
create index on post_jobs (candidate_id, id desc);
-- One thing at a time per hero: a second click does not start the same work twice.
create unique index post_jobs_one_open on post_jobs (candidate_id) where state in ('queued', 'running');
