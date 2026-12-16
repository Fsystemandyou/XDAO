-- Was the text compared with the collected facts? Without this a text nobody checked looks like a clean one.
alter table candidates add column post_checked boolean not null default false;
update candidates set post_checked = true where dossier is not null and post_text is not null;

alter table post_jobs drop constraint post_jobs_kind_check;
alter table post_jobs add constraint post_jobs_kind_check check (kind in ('write', 'edit', 'trim', 'check'));
