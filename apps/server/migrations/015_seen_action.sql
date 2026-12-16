-- Whether the cut stretch shows the event itself: true = seen in the frames, false = only talked about,
-- null = not looked at (an older clip, or a story where there was nothing to see).
alter table clips
    add column shows_action boolean,
    add column seen_note    text;
