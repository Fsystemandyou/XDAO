-- The tab "Видео" as a whole workshop: parts cut from a video, videos joined into one, links to other sites.
-- A part keeps the video it was cut from; when that one is removed the parts stay as videos of their own.
alter table videos add column part_of bigint references videos (id) on delete set null;
-- What the work needs beside the settings: {ranges, look, done} to cut, {ids} to join, {height} for a link.
alter table videos add column task jsonb;
create index videos_parts on videos (part_of) where part_of is not null;
alter table videos drop constraint videos_work_check;
alter table videos add constraint videos_work_check check (work in ('fetch', 'hook', 'make', 'away', 'link', 'split', 'join'));
