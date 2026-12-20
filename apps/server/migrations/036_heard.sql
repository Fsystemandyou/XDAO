-- Edges of a clip by its words, not by whole seconds; and the words themselves, recognised on this server
-- for clips that have no subtitles: {"file": <file they were heard in>, "language": "en", "text": "..."}.
alter table clips alter column start_s type double precision, alter column end_s type double precision;
alter table post_jobs alter column start_s type double precision, alter column end_s type double precision;
alter table clips add column if not exists heard jsonb;
