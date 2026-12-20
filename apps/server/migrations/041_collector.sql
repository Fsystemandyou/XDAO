-- Of the new posts the intake did not take, how many were too old (the others had too few views). Null: the file came before this was counted.
alter table inbox_files add column if not exists filtered_old int;

-- Crypto and markets filled "другое" together with AI, cities and adverts: half of what comes in is about them.
insert into categories (niche_id, slug, name, tone, sort_order)
select n.id, 'crypto', 'крипта и рынки', 'cool', 13
  from niches n
 where exists (select 1 from categories c where c.niche_id = n.id and c.slug = 'other')
on conflict do nothing;

-- A post labelled before its category existed keeps its label until it is read again: without one it could not be used meanwhile.
alter table x_posts add column if not exists relabel boolean not null default false;
update x_posts p set relabel = true, label_attempts = 0
  from categories c
 where c.id = p.category_id and c.slug = 'other' and p.labeled_at is not null and p.text <> '';
