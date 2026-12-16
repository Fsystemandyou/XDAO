-- The same plot told wider and wider: a thread that finds nobody searches by the next one.
alter table plot_analyses
    add column levels jsonb not null default '[]'::jsonb;
