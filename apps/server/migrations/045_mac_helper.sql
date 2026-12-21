-- A video from YouTube is fetched by a small program on the operator's own computer ('away'): the server is refused there.
alter table videos add column cut jsonb;
comment on column videos.cut is 'What to take from YouTube: {youtubeId, startS, endS}; no edges = the whole video.';
alter table videos drop constraint videos_work_check;
alter table videos add constraint videos_work_check check (work in ('fetch', 'hook', 'make', 'away'));

create table helpers (
    id         serial primary key,
    -- The key itself is shown once, in the command that installs the program, and is not kept.
    key_hash   text not null unique,
    seen_at    timestamptz,
    created_at timestamptz not null default now()
);
