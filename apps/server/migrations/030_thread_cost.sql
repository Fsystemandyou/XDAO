-- The cost of one thread is summed up whenever it is opened.
create index llm_calls_thread on llm_calls (thread_id) where thread_id is not null;
