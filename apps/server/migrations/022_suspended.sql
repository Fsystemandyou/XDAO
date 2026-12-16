-- X suspends an account for good, unlike a limit that may pass: such an account is never put back to work from the panel.
alter table accounts drop constraint accounts_status_check;
alter table accounts add constraint accounts_status_check
    check (status in ('active', 'paused', 'logged_out', 'limited', 'suspended'));
