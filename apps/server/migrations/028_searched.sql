-- What each search round looked for, in order: the exact plot or a wider version of it.
alter table threads add column searched text[] not null default '{}';
