-- What a model that watches YouTube videos by link found in each of the hero's videos, by the video's id:
-- {"<id>": {"moment": {"startS": 75, "endS": 102, ...} | null, "note": "why not", "at": <ms>}}.
alter table candidates add column if not exists watched jsonb not null default '{}'::jsonb;
