-- The videos a clip search has picked for a hero: shown on the card, and opened by the next attempt without searching again.
alter table candidates add column if not exists found_videos jsonb;
