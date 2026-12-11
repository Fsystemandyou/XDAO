-- Stage 2b: labelling posts with a model (hero, category, minor flag).

alter table x_posts
    add column labeled_at      timestamptz,                 -- null = not labelled yet
    add column label_attempts  int not null default 0;      -- give up after a few failures

create index x_posts_unlabeled_idx on x_posts (niche_id, posted_at desc) where labeled_at is null;

-- Demo and earlier rows already carry their labels.
update x_posts set labeled_at = now() where hero_id is not null or category_id is not null;
