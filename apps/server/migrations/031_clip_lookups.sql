-- Clips and sources are always asked for by their hero: without these the whole table is read every time,
-- and the panel asks every few seconds.
create index if not exists clips_candidate on clips (candidate_id);
create index if not exists candidate_sources_candidate on candidate_sources (candidate_id);
