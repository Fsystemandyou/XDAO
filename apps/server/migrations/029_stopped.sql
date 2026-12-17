-- Set when the operator stopped the thread: nothing may set it going again by itself.
alter table threads add column stopped_at timestamptz;
-- Set while a clip is being looked for, by the thread or by request: the same hero is not searched for twice at once.
alter table candidates add column clip_started_at timestamptz;
