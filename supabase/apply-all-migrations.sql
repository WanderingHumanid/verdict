-- Verdict schema: all supabase/migrations/*.sql concatenated in filename order.
-- Paste this whole file into the new project's SQL Editor and run it once.

-- ===== 20261002090000_create_debate_records.sql =====
create table public.debate_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  topic text not null check (char_length(topic) between 3 and 240),
  learner_position text not null check (learner_position in ('for', 'against')),
  persona text not null check (persona in ('strategist', 'skeptic', 'diplomat')),
  difficulty text not null check (difficulty in ('warm-up', 'challenge', 'cross-examination')),
  duration_minutes smallint not null check (duration_minutes between 2 and 10),
  status text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index debate_sessions_owner_created_idx
  on public.debate_sessions (user_id, created_at desc);

create table public.debate_turns (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.debate_sessions(id) on delete cascade,
  turn_index smallint not null check (turn_index >= 0),
  speaker text not null check (speaker in ('learner', 'opponent')),
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now(),
  unique (session_id, turn_index)
);

create index debate_turns_session_order_idx
  on public.debate_turns (session_id, turn_index);

alter table public.debate_sessions enable row level security;
alter table public.debate_turns enable row level security;

revoke all on public.debate_sessions from anon, authenticated;
revoke all on public.debate_turns from anon, authenticated;
grant select, insert, update, delete on public.debate_sessions to authenticated;
grant select, insert, update, delete on public.debate_turns to authenticated;

create policy "Learners manage their own debate sessions"
  on public.debate_sessions
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Learners manage turns in their own sessions"
  on public.debate_turns
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.debate_sessions
      where debate_sessions.id = debate_turns.session_id
        and debate_sessions.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.debate_sessions
      where debate_sessions.id = debate_turns.session_id
        and debate_sessions.user_id = (select auth.uid())
    )
  );


-- ===== 20261002110000_create_debate_analyses.sql =====
create table public.debate_analyses (
  session_id uuid primary key references public.debate_sessions(id) on delete cascade,
  report jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.debate_analyses enable row level security;
revoke all on public.debate_analyses from anon, authenticated;
grant select, insert, update, delete on public.debate_analyses to authenticated;

create policy "Learners manage analysis for their own sessions"
  on public.debate_analyses
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.debate_sessions
      where debate_sessions.id = debate_analyses.session_id
        and debate_sessions.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.debate_sessions
      where debate_sessions.id = debate_analyses.session_id
        and debate_sessions.user_id = (select auth.uid())
    )
  );


-- ===== 20261002120000_create_presentation_feedback.sql =====
create table public.presentation_feedbacks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id uuid references public.debate_sessions(id) on delete cascade,
  topic text check (topic is null or char_length(topic) between 3 and 240),
  transcript text not null check (char_length(transcript) between 1 and 8000),
  signals jsonb not null,
  report jsonb not null,
  created_at timestamptz not null default now()
);

create index presentation_feedbacks_owner_created_idx
  on public.presentation_feedbacks (user_id, created_at desc);

alter table public.presentation_feedbacks enable row level security;
revoke all on public.presentation_feedbacks from anon, authenticated;
grant select, insert, update, delete on public.presentation_feedbacks to authenticated;

create policy "Learners manage their own presentation feedback"
  on public.presentation_feedbacks
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);


-- ===== 20261002140000_profiles_topics_audio.sql =====
create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 60),
  experience text check (experience is null or experience in ('new', 'developing', 'confident')),
  goals text check (goals is null or char_length(goals) between 1 and 500),
  retain_audio boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select, insert, update, delete on public.profiles to authenticated;

create policy "Learners manage their own profile"
  on public.profiles
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table public.custom_topics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 240),
  domain text check (domain is null or char_length(domain) between 1 and 60),
  created_at timestamptz not null default now()
);

create index custom_topics_owner_created_idx
  on public.custom_topics (user_id, created_at desc);

alter table public.custom_topics enable row level security;
revoke all on public.custom_topics from anon, authenticated;
grant select, insert, update, delete on public.custom_topics to authenticated;

create policy "Learners read curated and own topics"
  on public.custom_topics
  for select
  to authenticated
  using (user_id is null or user_id = (select auth.uid()));

create policy "Learners manage their own topics"
  on public.custom_topics
  for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy "Learners update their own topics"
  on public.custom_topics
  for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Learners delete their own topics"
  on public.custom_topics
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

insert into public.custom_topics (user_id, title, domain) values
  (null, 'Should social platforms verify every user?', 'technology'),
  (null, 'Do grades measure what matters?', 'education'),
  (null, 'Should cities ban cars from their centres?', 'cities'),
  (null, 'Is a four-day work week better for everyone?', 'work');

alter table public.presentation_feedbacks add column audio_path text;

insert into storage.buckets (id, name, public)
  values ('presentation-audio', 'presentation-audio', false)
  on conflict (id) do nothing;

create policy "Learners manage their own audio"
  on storage.objects
  for all
  to authenticated
  using (bucket_id = 'presentation-audio' and (storage.foldername(name))[1] = (select auth.uid()::text))
  with check (bucket_id = 'presentation-audio' and (storage.foldername(name))[1] = (select auth.uid()::text));


-- ===== 20261010120000_create_learning_plans.sql =====
create table public.learning_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan jsonb not null,
  sessions_considered int not null default 0 check (sessions_considered between 0 and 500),
  created_at timestamptz not null default now()
);

create index learning_plans_owner_created_idx
  on public.learning_plans (user_id, created_at desc);

alter table public.learning_plans enable row level security;
revoke all on public.learning_plans from anon, authenticated;
grant select, insert, update, delete on public.learning_plans to authenticated;

create policy "Learners manage their own learning plans"
  on public.learning_plans
  for all
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));


-- ===== 20261011120000_profile_preferences.sql =====
-- Onboarding answers that personalise practice, stored beside the rest of the learner profile.

alter table public.profiles
  add column purpose text
    check (purpose is null or purpose in ('school', 'university', 'interview', 'confidence', 'competition')),
  add column practice_goal text
    check (practice_goal is null or practice_goal in ('structure', 'evidence', 'nerves', 'hostile', 'win')),
  add column focus_areas text[] not null default '{}'
    check (focus_areas <@ array['argument', 'delivery', 'confidence']::text[]),
  add column preferences_updated_at timestamptz;


-- ===== 20261024150000_profile_app_settings.sql =====
alter table public.profiles
  add column app_settings jsonb not null default '{"adaptiveTactics":true,"usePracticeHistory":true,"replyLength":"standard"}'::jsonb
  check (jsonb_typeof(app_settings) = 'object');


-- ===== 20261024160000_debate_turn_challenge_metadata.sql =====
alter table public.debate_turns
  add column kind text not null default 'standard'
    check (kind in ('standard', 'challenge')),
  add column challenge_depth smallint
    check (challenge_depth between 1 and 2),
  add column challenge_target text
    check (char_length(challenge_target) between 1 and 400);

-- A follow-up is only meaningful on an opponent turn with a depth and target.
alter table public.debate_turns
  add constraint debate_turns_challenge_shape
  check (
    (kind = 'standard' and challenge_depth is null and challenge_target is null)
    or (kind = 'challenge' and challenge_depth is not null)
  );


-- ===== 20261024170000_plan_drill_completion.sql =====
create table public.learning_plan_drills (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.learning_plans(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  drill_index smallint not null check (drill_index between 0 and 23),
  completed_at timestamptz not null default now(),
  unique (plan_id, drill_index)
);

create index learning_plan_drills_owner_idx
  on public.learning_plan_drills (user_id, plan_id);

alter table public.learning_plan_drills enable row level security;
revoke all on public.learning_plan_drills from anon, authenticated;
grant select, insert, update, delete on public.learning_plan_drills to authenticated;

create policy "Learners manage completion for their own plans"
  on public.learning_plan_drills
  for all
  to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.learning_plans
      where learning_plans.id = learning_plan_drills.plan_id
        and learning_plans.user_id = (select auth.uid())
    )
  )
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.learning_plans
      where learning_plans.id = learning_plan_drills.plan_id
        and learning_plans.user_id = (select auth.uid())
    )
  );


-- ===== 20261105120000_add_debate_verdict.sql =====
alter table public.debate_analyses
  add column verdict jsonb;


-- ===== 20261112120000_profile_onboarding_done.sql =====
-- Whether the learner has finished the one-time setup sheet.
--
-- The browser copy in localStorage was the only record, so a learner who
-- onboarded on a phone was asked to onboard again on a laptop. This column
-- makes the step per-account rather than per-device.

alter table public.profiles
  add column onboarding_done boolean not null default false;


-- ===== 20261112130000_analysis_superseded.sql =====
-- Whether the saved review no longer covers the round's current transcript.
--
-- Continuing a rehearsal in the debate room extends the transcript, so the
-- review that was saved for the earlier turns no longer describes it. The
-- row is kept and marked instead of being deleted, so the learner can still
-- read the earlier review while the new one is being written.

alter table public.debate_analyses
  add column superseded boolean not null default false;

