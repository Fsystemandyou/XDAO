-- BIO-SCAN HUD: a new video made from another one with the scan drawn over chosen seconds.
alter table videos drop constraint videos_work_check;
alter table videos add constraint videos_work_check check (work in ('fetch', 'hook', 'make', 'away', 'link', 'split', 'join', 'scan'));
