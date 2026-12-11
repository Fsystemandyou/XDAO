-- Stage 4b: hero search inside a thread.

alter table niches
    add column min_fame int not null default 40;   -- heroes below this fame score are dropped

alter table candidates
    add column involves_minor boolean not null default false;

create index candidates_thread_status_idx on candidates (thread_id, status);
