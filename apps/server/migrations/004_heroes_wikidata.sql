-- Stage 3: linking heroes to Wikidata and measuring fame.

alter table heroes
    add column enriched_at      timestamptz,             -- null = Wikidata not asked yet
    add column enrich_attempts  int not null default 0,
    add column wiki_title       text,                    -- English Wikipedia article
    add column sitelinks        int,                     -- language editions with an article
    add column pageviews_12m    bigint,                  -- English Wikipedia views, last 12 full months
    add column fame_score       int;                     -- 0..100, see fameScore() in @xdao/shared

create index heroes_enrich_idx on heroes (id) where enriched_at is null;
