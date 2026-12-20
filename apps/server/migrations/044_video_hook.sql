-- The hook of a video: what a model saw in its first seconds {id, ask, text, track}. The panel sends back the texts, the places stay here.
alter table videos add column hook jsonb;
alter table videos add column hook_ask jsonb;
alter table videos drop constraint videos_work_check;
alter table videos add constraint videos_work_check check (work in ('fetch', 'hook', 'make'));
