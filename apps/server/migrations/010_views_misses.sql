-- How many times in a row a post's own page was opened and gave nothing back
-- (deleted or hidden post). After three such misses the page is left alone.
alter table x_posts add column views_misses int not null default 0;
