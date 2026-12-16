-- A short retelling in Russian of what a hit tells, written once from its whole text.
alter table x_posts
    add column retelling          text,
    add column retelling_attempts int not null default 0;
