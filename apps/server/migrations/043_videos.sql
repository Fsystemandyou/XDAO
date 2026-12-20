-- The tab "Видео": videos the operator edits by hand, apart from heroes and threads.
create table videos (
    id            bigserial primary key,
    niche_id      int not null references niches (id) on delete cascade,
    name          text not null,
    -- The post the video was taken from; null for a file from the computer.
    source_url    text,
    file_name     text,
    width         int,
    height        int,
    duration_s    real,
    has_audio     boolean not null default false,
    -- What is asked for: one work at a time for a video, so the row itself is the place in the queue.
    work          text check (work in ('fetch', 'make')),
    running       boolean not null default false,
    asked_at      timestamptz,
    resumed       int not null default 0,
    error         text,
    edit          jsonb,
    -- The words heard in the stretch {startS, endS, segments}: another colour does not need them heard again.
    heard         jsonb,
    result_name   text,
    result_bytes  bigint,
    result_width  int,
    result_height int,
    result_s      real,
    made_at       timestamptz,
    created_at    timestamptz not null default now()
);
create index videos_niche on videos (niche_id, id desc);
create index videos_waiting on videos (asked_at) where work is not null;

create table video_presets (
    id         serial primary key,
    niche_id   int not null references niches (id) on delete cascade,
    name       text not null,
    look       jsonb not null,
    created_at timestamptz not null default now(),
    unique (niche_id, name)
);
