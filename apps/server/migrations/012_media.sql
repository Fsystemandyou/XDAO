-- The picture of a post (or the still of its video), by its address on X's own image server.
alter table x_posts
    add column media_url  text,
    add column media_kind text check (media_kind in ('image', 'video'));
