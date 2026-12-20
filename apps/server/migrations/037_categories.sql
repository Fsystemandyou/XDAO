-- A third of the week's posts were "другое": police videos, AI, politics and cities had no category of their own.
insert into categories (niche_id, slug, name, tone, sort_order)
select n.id, v.slug, v.name, v.tone, v.sort_order
  from niches n
 cross join (values ('police', 'полиция и задержания', 'cool', 9), ('tech', 'ИИ и технологии', 'cool', 10),
                    ('politics', 'политика', 'cool', 11), ('places', 'города и образ жизни', 'cool', 12)) as v(slug, name, tone, sort_order)
 where exists (select 1 from categories c where c.niche_id = n.id and c.slug = 'other')
on conflict do nothing;
-- "Другое" stays the last one.
update categories set sort_order = 99 where slug = 'other';
