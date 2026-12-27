-- Separate observed reasoning from broad rubric averages. No historical mastery backfill.
create table public.skills (
  id text primary key,
  label text not null,
  rubric_version int not null default 1,
  unique (id, rubric_version)
);
insert into public.skills (id, label) values
  ('claim_scope','Qualify a claim'), ('premise_identification','Identify a premise'),
  ('rebuttal','Answer a premise'), ('evidence_relevance','Connect evidence to a claim'),
  ('causal_reasoning','Explain causation'), ('delivery','Delivery');

create table public.skill_edges (
  prerequisite text references public.skills(id),
  dependent text references public.skills(id),
  primary key (prerequisite, dependent),
  check (prerequisite <> dependent)
);
insert into public.skill_edges values
  ('claim_scope','premise_identification'), ('premise_identification','rebuttal'),
  ('evidence_relevance','causal_reasoning');

alter table public.debate_analyses add column evidence_revision uuid not null default gen_random_uuid();

create table public.observations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  skill_id text not null,
  rubric_version int not null default 1,
  foreign key (skill_id, rubric_version) references public.skills(id, rubric_version),
  session_id uuid references public.debate_analyses(session_id) on delete cascade,
  turn_id uuid references public.debate_turns(id) on delete cascade,
  feedback_id uuid references public.presentation_feedbacks(id) on delete cascade,
  source_id uuid generated always as (coalesce(session_id,feedback_id)) stored,
  source_type text generated always as (case when feedback_id is null then 'debate' else 'delivery' end) stored,
  topic text not null,
  span_start numeric not null check (span_start >= 0),
  span_end numeric not null check (span_end > span_start),
  quote text,
  note text not null check (char_length(note) between 1 and 400),
  outcome text not null check (outcome in ('success','difficulty','signal')),
  assistance text not null check (assistance in ('independent','assisted','unknown')),
  observed_at timestamptz not null,
  check ((session_id is not null and turn_id is not null and feedback_id is null
          and quote is not null and skill_id <> 'delivery' and outcome <> 'signal')
      or (feedback_id is not null and session_id is null and turn_id is null
          and quote is null and skill_id = 'delivery' and outcome = 'signal')),
  unique (source_type, source_id, skill_id, span_start, span_end, rubric_version)
);
-- One judgement per skill per debate even when a replay selects a different quotation.
create unique index observations_debate_skill on public.observations(session_id,skill_id,rubric_version)
  where session_id is not null;
create index observations_timeline on public.observations(user_id,observed_at desc);

alter table public.skills enable row level security;
alter table public.skill_edges enable row level security;
alter table public.observations enable row level security;
revoke all on public.skills,public.skill_edges,public.observations from public, anon, authenticated;
grant select on public.skills,public.skill_edges,public.observations to authenticated;
grant delete on public.observations to authenticated;
create policy read_skills on public.skills for select to authenticated using (true);
create policy read_prerequisites on public.skill_edges for select to authenticated using (true);
create policy read_own_observations on public.observations for select to authenticated
  using (user_id = (select auth.uid()));
create policy forget_own_observations on public.observations for delete to authenticated
  using (user_id = (select auth.uid()));

-- Revisions invalidate pending assessments as well as committed ones.
create function public.invalidate_skill_evidence() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'debate_analyses' then
    delete from public.observations where session_id = old.session_id;
    new.evidence_revision := gen_random_uuid();
  elsif tg_table_name = 'presentation_feedbacks' then
    delete from public.observations where feedback_id = old.id;
  elsif tg_table_name = 'debate_sessions' then
    update public.debate_analyses set superseded = true where session_id = old.id;
  else
    if tg_op <> 'INSERT' then
      update public.debate_analyses set superseded = true where session_id = old.session_id;
    end if;
    if tg_op <> 'DELETE' then
      update public.debate_analyses set superseded = true where session_id = new.session_id;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.invalidate_skill_evidence() from public, anon, authenticated;
create trigger invalidate_review before update of report,superseded,evidence_revision,session_id
  on public.debate_analyses for each row execute function public.invalidate_skill_evidence();
create trigger invalidate_take before update of topic,signals,report,transcript,created_at
  on public.presentation_feedbacks for each row execute function public.invalidate_skill_evidence();
create trigger invalidate_motion after update of status,topic,learner_position,started_at
  on public.debate_sessions for each row
  when (old.topic is distinct from new.topic or old.learner_position is distinct from new.learner_position
    or old.started_at is distinct from new.started_at or new.status <> 'completed')
  execute function public.invalidate_skill_evidence();
create trigger invalidate_transcript after insert or update or delete
  on public.debate_turns for each row execute function public.invalidate_skill_evidence();

-- The caller proposes observations, never ownership, source time, topic or span offsets.
-- Assistance is a learner declaration. These records are practice evidence only.
create function public.record_skill_evidence(
  p_session uuid, p_revision uuid, p_assistance text, p_items jsonb
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  src record;
  t record;
  item jsonb;
  fragment text;
  pos int;
  inserted int := 0;
begin
  select s.topic,s.started_at into src from public.debate_sessions s
    join public.debate_analyses a on a.session_id=s.id
    where s.id=p_session and s.user_id=auth.uid() and s.status='completed'
      and not a.superseded and a.evidence_revision=p_revision
    for update of s,a;
  if not found then raise exception 'No current review' using errcode='42501'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 5
    then raise exception 'Invalid evidence batch'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    select id,content into t from public.debate_turns where session_id=p_session
      and speaker='learner' and turn_index=(item->>'turn_index')::int;
    fragment := item->>'quote';
    pos := strpos(t.content,fragment)-1;
    if pos is null or pos < 0 or char_length(fragment) not between 5 and 600
      or char_length(trim(fragment)) < 5 then raise exception 'No matching learner quote'; end if;
    insert into public.observations(user_id,skill_id,session_id,turn_id,topic,span_start,span_end,
      quote,note,outcome,assistance,observed_at)
    values(auth.uid(),item->>'skill_id',p_session,t.id,src.topic,pos,pos+char_length(fragment),
      fragment,trim(item->>'note'),item->>'outcome',p_assistance,src.started_at)
    on conflict do nothing;
    if found then inserted := inserted + 1; end if;
  end loop;
  return inserted;
end $$;

-- Measured intervals come directly from saved signals, never from generated prose.
create function public.record_delivery_evidence(p_feedback uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  src record;
  event jsonb;
  inserted int := 0;
  lo numeric;
  hi numeric;
begin
  select * into src from public.presentation_feedbacks
    where id=p_feedback and user_id=auth.uid() for update;
  if not found then raise exception 'No take' using errcode='42501'; end if;
  if jsonb_typeof(src.signals->'events') is distinct from 'array' then return 0; end if;
  for event in select value from jsonb_array_elements(src.signals->'events') limit 30 loop
    if jsonb_typeof(event->'start') is distinct from 'number'
      or jsonb_typeof(event->'end') is distinct from 'number'
      or jsonb_typeof(src.signals->'duration_sec') is distinct from 'number' then continue; end if;
    lo := (event->>'start')::numeric;
    hi := (event->>'end')::numeric;
    if lo < 0 or hi <= lo or hi > (src.signals->>'duration_sec')::numeric then continue; end if;
    insert into public.observations(user_id,skill_id,feedback_id,topic,span_start,span_end,
      note,outcome,assistance,observed_at)
    values(auth.uid(),'delivery',src.id,coalesce(src.topic,'Delivery take'),lo,hi,
      left(coalesce(nullif(event->>'label',''),'Delivery event'),400),'signal','unknown',src.created_at)
    on conflict do nothing;
    if found then inserted := inserted + 1; end if;
  end loop;
  return inserted;
end $$;
revoke all on function public.record_skill_evidence(uuid,uuid,text,jsonb),
  public.record_delivery_evidence(uuid) from public,anon,authenticated;
grant execute on function public.record_skill_evidence(uuid,uuid,text,jsonb),
  public.record_delivery_evidence(uuid) to authenticated;
