-- New posts of a file the intake did not take: too old to become a hit, or with too few views.
alter table inbox_files add column if not exists filtered int not null default 0;
