-- Posts of the feed are read again by their links: when that was last done, and how many times in a row the post was not there.
alter table x_posts
    add column link_read_at timestamptz,
    add column link_misses  int not null default 0;
