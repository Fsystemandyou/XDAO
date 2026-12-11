-- Stage 5: clips for accepted heroes.

alter table threads
    add column search_outcome text check (search_outcome in ('done', 'partial'));  -- result of the search, kept while clips are looked for

alter table candidates
    add column clip_state     text not null default 'pending'
                              check (clip_state in ('pending', 'found', 'none', 'error')),
    add column clip_attempts  int not null default 0,
    add column clip_note      text;

alter table clips
    add column quote text;
