-- Whether the learner has finished the one-time setup sheet.
--
-- The browser copy in localStorage was the only record, so a learner who
-- onboarded on a phone was asked to onboard again on a laptop. This column
-- makes the step per-account rather than per-device.

alter table public.profiles
  add column onboarding_done boolean not null default false;
