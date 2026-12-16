-- What the fact check said about the text before the last change: "вернуть прежний" brings it back together with the text.
alter table candidates add column post_prev_check jsonb;
