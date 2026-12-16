-- "Найти другой клип": one more kind of work the operator can ask for.
alter table post_jobs drop constraint post_jobs_kind_check;
alter table post_jobs add constraint post_jobs_kind_check check (kind in ('write', 'edit', 'trim', 'check', 'clip'));
