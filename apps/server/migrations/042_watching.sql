-- The stretches of videos are looked for by themselves, hero after hero; the hero the operator has opened goes first.
alter table candidates add column if not exists watch_asked_at timestamptz;
alter table candidates add column if not exists watch_started_at timestamptz;
-- The end of the last look, with or without a result; when the next one may be; what stood in its way.
alter table candidates add column if not exists watch_done_at timestamptz;
alter table candidates add column if not exists watch_again_at timestamptz;
alter table candidates add column if not exists watch_note text;
