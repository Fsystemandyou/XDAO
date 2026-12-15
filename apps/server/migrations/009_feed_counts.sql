-- Since its 2026 redesign X shows no view count in feeds, on profile pages or in search:
-- only replies, reposts and likes. Views are shown on a post's own page.
-- So the feed's counters are kept on the post itself and decide which posts are worth
-- opening one by one to read their views (post_metrics stays "measurements with views").
alter table x_posts
    add column feed_likes      bigint,
    add column feed_reposts    bigint,
    add column feed_replies    bigint,
    add column feed_seen_at    timestamptz,
    -- When the post was last put into a task that opens its page. A post whose page
    -- gives no views (deleted, hidden) must not be queued again every minute.
    add column views_tried_at  timestamptz;
