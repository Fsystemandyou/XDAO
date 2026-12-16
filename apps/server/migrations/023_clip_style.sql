-- Dressing a clip: an upright frame, the logo, colours. The clean cut is kept beside the dressed
-- file, so another look is made from it and not from an already re-encoded one.
alter table clips
    add column style        jsonb,      -- how file_name is dressed; null = it is the clean cut itself
    add column clean_name   text,       -- the clean cut, while file_name is a dressed copy of it
    add column clean_width  int,
    add column clean_height int;

alter table niches
    add column clip_style jsonb,        -- the last look used: the next clip starts from it
    add column logo_name  text;         -- file in MEDIA_DIR/logo

alter table post_jobs add column clip_style jsonb;
alter table post_jobs drop constraint post_jobs_kind_check;
alter table post_jobs add constraint post_jobs_kind_check check (kind in ('write', 'edit', 'trim', 'check', 'clip', 'style'));
