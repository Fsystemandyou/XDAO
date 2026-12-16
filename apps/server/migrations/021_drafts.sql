alter table candidates
    add column written_at timestamptz,  -- when the present post was written; drafts are shown newest first
    add column hidden_at  timestamptz;  -- put away by the operator: kept, but out of the drafts
update candidates c set written_at = (select max(j.finished_at) from post_jobs j where j.candidate_id = c.id and j.kind = 'write' and j.state = 'done');
