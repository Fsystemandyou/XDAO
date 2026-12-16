-- When the team put the hero's post on X; null while it is still a draft.
alter table candidates add column posted_at timestamptz;
