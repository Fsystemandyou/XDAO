-- How many times a piece of work was dropped halfway and started anew. Work that brings the dispatcher down
-- every time it is taken must not be taken for ever: each new start spends model calls.
alter table post_jobs add column if not exists resumed int not null default 0;
alter table threads add column if not exists resumed int not null default 0;
