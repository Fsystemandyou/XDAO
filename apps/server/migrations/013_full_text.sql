-- X shows only the beginning of a long post in a feed; the whole text is on the post's own page.
alter table x_posts
    add column text_cut  boolean not null default false,  -- only the beginning is stored so far
    add column label_cut boolean not null default false;  -- hero, category and minor flag were decided from the beginning only

-- Until now the beginning was stored together with the words of the button after it.
update x_posts
   set text = regexp_replace(text, '\s*Show more\s*$', ''),
       text_cut = true,
       label_cut = labeled_at is not null
 where text ~ 'Show more\s*$';

update x_mentions set text = regexp_replace(text, '\s*Show more\s*$', '') where text ~ 'Show more\s*$';
