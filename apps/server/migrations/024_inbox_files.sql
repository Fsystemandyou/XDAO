-- What came through the inbox folder, one row per file: shown in the analytics tab, so that a silent
-- or a half-empty collector is seen at once.
create table inbox_files (
    id          bigserial primary key,
    name        text not null,                          -- as it lies in inbox/done or inbox/bad
    received_at timestamptz not null default now(),
    broken      text,                                   -- why the file could not be read; null = it was
    posts       int not null default 0,                 -- posts in the file
    created     int,                                    -- of them new; null = not known
    measured    int,                                    -- view counts stored; null = not known
    skipped     int not null default 0,
    no_picture  int not null default 0,
    text_cut    int not null default 0
);
create index inbox_files_received_idx on inbox_files (received_at desc);
