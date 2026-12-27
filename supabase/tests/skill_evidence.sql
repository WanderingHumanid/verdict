-- Isolated CI database only. All fixtures and changes roll back.
begin;
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222');
insert into public.debate_sessions(id,user_id,topic,learner_position,persona,difficulty,duration_minutes,status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111',
        'Universal transit','for','skeptic','challenge',5,'completed');
insert into public.debate_turns(session_id,turn_index,speaker,content) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',0,'learner','🚇 Transit helps workers.'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'opponent','What about cost?');
insert into public.debate_analyses(session_id,report) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','{}');
insert into public.presentation_feedbacks(id,user_id,transcript,signals,report) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','Test',
 '{"duration_sec":9,"events":[{"start":1,"end":3},{"start":4,"end":11}]}','{}');
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-4111-8111-111111111111';
do $$
declare
  s uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  f uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  rev uuid;
  batch jsonb := '[{"skill_id":"claim_scope","turn_index":0,"quote":"Transit helps","note":"Check scope","outcome":"difficulty"}]';
begin
  assert not exists (
    with recursive walk(node, visited, cycle) as (
      select id,array[id],false from public.skills
      union all
      select e.dependent,visited||e.dependent,e.dependent=any(visited)
      from walk join public.skill_edges e on e.prerequisite=node where not cycle
    ) select from walk where cycle
  );
  select evidence_revision into strict rev from public.debate_analyses where session_id=s;
  assert not has_table_privilege('authenticated','public.observations','INSERT');
  assert not has_table_privilege('authenticated','public.observations','UPDATE');
  assert public.record_skill_evidence(s,rev,'unknown',batch)=1;
  assert public.record_skill_evidence(s,rev,'independent',batch)=0;
  assert exists(select from public.observations where span_start=2 and span_end=15 and assistance='unknown');
  assert public.record_delivery_evidence(f)=1;
  assert public.record_delivery_evidence(f)=0;
  begin
    perform public.record_skill_evidence(s,rev,'unknown',
      '[{"skill_id":"rebuttal","turn_index":1,"quote":"What about cost?","note":"Test","outcome":"success"}]');
    raise exception 'Accepted opponent evidence';
  exception when raise_exception then
    if sqlerrm <> 'No matching learner quote' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
  assert not exists(select from public.observations);
  delete from public.observations;
  begin
    perform public.record_skill_evidence(s,rev,'unknown',batch);
    raise exception 'Accepted another owner';
  exception when insufficient_privilege then null; end;
  begin
    perform public.record_delivery_evidence(f);
    raise exception 'Accepted another take';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
  assert (select count(*) from public.observations)=2;
  update public.debate_analyses set superseded=true where session_id=s;
  assert not exists(select from public.observations where session_id=s);
  update public.debate_analyses set superseded=false where session_id=s;
  begin
    perform public.record_skill_evidence(s,rev,'unknown',batch);
    raise exception 'Accepted stale evidence';
  exception when insufficient_privilege then null; end;
  select evidence_revision into strict rev from public.debate_analyses where session_id=s;
  assert public.record_skill_evidence(s,rev,'unknown',batch)=1;
  delete from public.observations where session_id=s;
  assert public.record_skill_evidence(s,rev,'unknown',batch)=1;
  delete from public.debate_sessions where id=s;
  delete from public.presentation_feedbacks where id=f;
  assert not exists(select from public.observations);
end $$;
rollback;
