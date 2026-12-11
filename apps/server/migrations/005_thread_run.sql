-- Stage 4a: running a thread. Why it stopped, if it did.

alter table threads
    add column error text;

create index threads_queue_idx on threads (status, created_at) where status = 'queued';
