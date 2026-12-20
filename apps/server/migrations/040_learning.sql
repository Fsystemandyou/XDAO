-- The panel recognises its own texts among the published posts and lets their results teach the next ones.
alter table candidates
    -- The link was found by the panel, not given by the operator.
    add column posted_found boolean not null default false,
    -- Posts the operator has taken the mark off: they are not to be found again.
    add column not_posts text[] not null default '{}';

-- How many of our posts the writer was shown when this text was made; 0: none. Tells later whether it helps.
alter table post_jobs add column learned_from int;
