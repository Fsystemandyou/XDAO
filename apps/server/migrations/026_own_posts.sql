-- The post the team published about a hero, given by its link: its views are read like those of any other post.
alter table candidates
    add column posted_post_id text references x_posts(id) on delete set null;
