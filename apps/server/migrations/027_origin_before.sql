-- A post marked as the team's own by its link may have been somebody's hit: taking the link back restores where it came from.
alter table x_posts add column origin_before text;
