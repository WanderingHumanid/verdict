-- Whether the saved review no longer covers the round's current transcript.
--
-- Continuing a rehearsal in the debate room extends the transcript, so the
-- review that was saved for the earlier turns no longer describes it. The
-- row is kept and marked instead of being deleted, so the learner can still
-- read the earlier review while the new one is being written.

alter table public.debate_analyses
  add column superseded boolean not null default false;
