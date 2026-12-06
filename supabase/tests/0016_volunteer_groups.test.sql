begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temporary table group_fixture_ids (key text primary key, id uuid not null);
grant select, insert on group_fixture_ids to authenticated;
create function pg_temp.fixture(key_name text) returns uuid language sql stable as $$
  select id from pg_temp.group_fixture_ids where key = key_name;
$$;

select is(
  (select count(*) from pg_class where oid in ('public.volunteer_groups'::regclass,
    'public.volunteer_group_memberships'::regclass) and relrowsecurity),
  2::bigint, 'both Groups tables have RLS'
);
select is(
  (select count(*) from pg_policy where polrelid in ('public.volunteer_groups'::regclass,
    'public.volunteer_group_memberships'::regclass)),
  0::bigint, 'Groups has no permissive table policies'
);
select ok(not exists (
  select from (values ('anon'), ('authenticated'), ('service_role')) as api(role_name)
  cross join (values ('public.volunteer_groups'), ('public.volunteer_group_memberships')) as tbl(table_name)
  where has_table_privilege(api.role_name, tbl.table_name, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
    or has_any_column_privilege(api.role_name, tbl.table_name, 'SELECT, INSERT, UPDATE, REFERENCES')
), 'API roles have no table or column ACL');
select ok(not exists (
  select from pg_class as tbl cross join lateral aclexplode(tbl.relacl) as acl
  where tbl.oid in ('public.volunteer_groups'::regclass, 'public.volunteer_group_memberships'::regclass)
    and acl.grantee = 0
), 'PUBLIC has no Groups table ACL');

select is((
  select count(*) from pg_proc as proc
  where proc.oid in (
    'public.list_volunteer_groups(text,text,uuid,integer)'::regprocedure,
    'public.get_volunteer_group(uuid)'::regprocedure,
    'public.create_volunteer_group(text,text)'::regprocedure,
    'public.update_volunteer_group(uuid,integer,text,text)'::regprocedure,
    'public.archive_volunteer_group(uuid,integer)'::regprocedure,
    'public.list_volunteer_group_memberships(uuid,text,uuid,integer)'::regprocedure,
    'public.search_volunteer_group_candidates(uuid,text,integer)'::regprocedure,
    'public.add_volunteer_group_member(uuid,uuid)'::regprocedure,
    'public.end_volunteer_group_membership(uuid,uuid)'::regprocedure
  ) and proc.prosecdef and proc.proconfig = array['search_path=""']
    and has_function_privilege('authenticated', proc.oid, 'EXECUTE')
    and not has_function_privilege('anon', proc.oid, 'EXECUTE')
    and not has_function_privilege('service_role', proc.oid, 'EXECUTE')
    and not exists (select from aclexplode(proc.proacl) as acl where acl.grantee = 0)
), 9::bigint, 'all nine public RPCs are hardened and executable only by authenticated API clients');

select ok(not exists (
  select from pg_proc as proc
  cross join (values ('anon'), ('authenticated'), ('service_role')) as api(role_name)
  where proc.oid in (
    'public.canonical_volunteer_group_text(text)'::regprocedure,
    'public.assert_volunteer_group_access(text)'::regprocedure,
    'public.lock_volunteer_group_mutation_access()'::regprocedure,
    'public.lock_active_volunteer_group(uuid,integer)'::regprocedure,
    'public.guard_volunteer_group_change()'::regprocedure,
    'public.guard_volunteer_group_membership_change()'::regprocedure,
    'public.audit_volunteer_group_change()'::regprocedure
  ) and (has_function_privilege(api.role_name, proc.oid, 'EXECUTE')
    or exists (select from aclexplode(proc.proacl) as acl where acl.grantee = 0))
), 'API roles and PUBLIC cannot execute any Group helper or trigger function');

select results_eq(
  $$select role.code, permission.code from public.role_permissions as grant_row
    join public.roles as role on role.id = grant_row.role_id
    join public.permissions as permission on permission.id = grant_row.permission_id
    where permission.code in ('group.read', 'group.manage') order by permission.code$$,
  $$values ('administrator'::text, 'group.manage'::text), ('administrator', 'group.read')$$,
  'both permissions are explicitly assigned only to administrator'
);
select is((select count(*) from pg_constraint where conrelid = 'public.volunteer_group_memberships'::regclass
  and contype = 'f' and confdeltype = 'r'
  and confrelid in ('public.volunteer_groups'::regclass, 'public.volunteers'::regclass)),
  2::bigint, 'both membership foreign keys restrict deletions');

insert into pg_temp.group_fixture_ids values
  ('missing', '76100000-0000-4000-8000-000000000000'),
  ('v1', '76200000-0000-4000-8000-000000000001'),
  ('v2', '76200000-0000-4000-8000-000000000002'),
  ('v3', '76200000-0000-4000-8000-000000000003');
insert into public.volunteers (id, full_name) values
  (pg_temp.fixture('v1'), U&'Fixture G016 \00C9lite %_\005C'),
  (pg_temp.fixture('v2'), U&'Fixture G016 \00C9lite %_\005C'),
  (pg_temp.fixture('v3'), 'Fixture G016 Elite ABC');

set local role anon;
select throws_ok($$select * from public.list_volunteer_groups()$$,
  '42501', 'permission denied for function list_volunteer_groups', 'anon cannot execute a read');
select throws_ok($$select * from public.create_volunteer_group('Anon')$$,
  '42501', 'permission denied for function create_volunteer_group', 'anon cannot execute a write');
reset role;

create function pg_temp.assert_group_denied(user_id uuid, label text) returns setof text language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', user_id, 'role', 'authenticated', 'roles', array['administrator'],
    'permissions', array['group.read', 'group.manage'])::text, true);
  return next throws_ok('select * from public.get_volunteer_group(pg_temp.fixture(''missing''))',
    '42501', 'permission_denied', label || ' cannot reveal whether a group exists');
  return next throws_ok('select * from public.add_volunteer_group_member(pg_temp.fixture(''missing''), pg_temp.fixture(''v1''))',
    '42501', 'permission_denied', label || ' cannot mutate before resource lookup');
end;
$$;

set local role authenticated;
select assertion.*
from (values
  ('coordinator', '00000000-0000-4000-8000-000000000006'),
  ('manager', '00000000-0000-4000-8000-000000000007'),
  ('volunteer', '00000000-0000-4000-8000-000000000001'),
  ('unprovisioned', '00000000-0000-4000-8000-000000000003')
) as subject(label, user_id)
cross join lateral pg_temp.assert_group_denied(subject.user_id::uuid, subject.label) as assertion;

reset role;
update public.accounts set status = 'suspended' where auth_user_id = '00000000-0000-4000-8000-000000000004';
set local role authenticated;
select * from pg_temp.assert_group_denied('00000000-0000-4000-8000-000000000004', 'suspended administrator');
reset role;
update public.accounts set status = 'active' where auth_user_id = '00000000-0000-4000-8000-000000000004';
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';

select throws_ok('select * from public.volunteer_groups', '42501',
  'permission denied for table volunteer_groups', 'administrator cannot read table directly');
select throws_ok('delete from public.volunteer_group_memberships', '42501',
  'permission denied for table volunteer_group_memberships', 'administrator cannot write table directly');
select throws_ok($$select * from public.create_volunteer_group(U&'\00A0\2000\FEFF')$$,
  '22023', 'invalid_group_details', 'ECMAScript whitespace alone is invalid');
select throws_ok($$select * from public.create_volunteer_group(repeat(U&'\+01F600', 121))$$,
  '22023', 'invalid_group_details', 'name rejects 121 supplementary code points');
select throws_ok($$select * from public.create_volunteer_group('Valid', repeat(U&'\+01F600', 1001))$$,
  '22023', 'invalid_group_details', 'description rejects 1001 supplementary code points');
select ok((select char_length(name) = 120 and char_length(description) = 1000
  from public.create_volunteer_group(repeat(U&'\+01F600', 120), repeat(U&'\+01F600', 1000))),
  'SQL counts supplementary characters as individual code points at both limits');

insert into pg_temp.group_fixture_ids
  select 'g1', id from public.create_volunteer_group(U&'\00A0G016\2000\2000\00C9lite %_\005C\FEFF', U&'\00A0\2000');
insert into pg_temp.group_fixture_ids
  select 'g2', id from public.create_volunteer_group(U&'G016 \00C9lite %_\005C', E'  First\t description  ');
insert into pg_temp.group_fixture_ids
  select 'g3', id from public.create_volunteer_group('G016 Elite ABC');

select ok((select name = U&'G016 \00C9lite %_\005C' and description is null and status = 'active'
  and revision = 1 and created_at = updated_at and archived_at is null
  from public.get_volunteer_group(pg_temp.fixture('g1'))), 'creation is canonical and supplies active server defaults');
select is((select description from public.get_volunteer_group(pg_temp.fixture('g2'))),
  'First description', 'descriptions normalize internal whitespace');
select isnt(pg_temp.fixture('g1'), pg_temp.fixture('g2'), 'duplicate names have distinct UUIDs');
select is((select count(*) from public.list_volunteer_groups(requested_search => U&'\00E9LITE %_\005C', requested_limit => 1)),
  2::bigint, 'case-insensitive literal group search returns lookahead for duplicate names');
select is((select count(*) from public.list_volunteer_groups('G016 Elite')), 1::bigint,
  'group search preserves accent differences');
select throws_ok($$select * from public.list_volunteer_groups(requested_status => 'pending')$$,
  '22023', 'invalid_group_list_filter', 'invalid group status rejected');
select throws_ok($$select * from public.list_volunteer_groups(requested_limit => null)$$,
  '22023', 'invalid_group_list_filter', 'explicit NULL group limit rejected');
select throws_ok($$select * from public.list_volunteer_groups(requested_after_id => pg_temp.fixture('missing'))$$,
  '22023', 'invalid_group_cursor', 'unknown group cursor rejected');
select throws_ok($$select * from public.get_volunteer_group(pg_temp.fixture('missing'))$$,
  'P0002', 'group_not_found', 'authorized read distinguishes a missing group');

select is((select revision from public.update_volunteer_group(pg_temp.fixture('g1'), 1, U&'G016\00A0\00C9lite %_\005C')),
  1, 'canonical no-op returns current revision');
select is((select revision from public.update_volunteer_group(pg_temp.fixture('g1'), 1, U&'G016 \00C9lite %_\005C', 'Group description')),
  2, 'descriptive edit increments revision once');
select throws_ok($$select * from public.update_volunteer_group(pg_temp.fixture('g1'), 1, U&'G016 \00C9lite %_\005C', 'Group description')$$,
  '23514', 'group_revision_conflict', 'stale revision takes precedence over a no-op');
select throws_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('g1'), 0)$$,
  '22023', 'invalid_group_revision', 'malformed revision rejected');

select is((select array_agg(volunteer_id) from public.search_volunteer_group_candidates(
  pg_temp.fixture('g1'), U&' \00E9LITE %_\005C ', 1)),
  array[pg_temp.fixture('v1'), pg_temp.fixture('v2')], 'candidate literal search orders homonyms by UUID and returns lookahead');
select is((select array_agg(key order by key) from public.search_volunteer_group_candidates(
  pg_temp.fixture('g1'), 'G016 Elite ABC') as candidate cross join lateral jsonb_object_keys(to_jsonb(candidate)) as key),
  array['volunteer_id', 'volunteer_name'], 'candidate projection only contains ID and name');
select throws_ok($$select * from public.search_volunteer_group_candidates(pg_temp.fixture('g1'), U&'\00A0')$$,
  '22023', 'invalid_group_candidate_filter', 'candidate search requires nonblank input');
select throws_ok($$select * from public.search_volunteer_group_candidates(pg_temp.fixture('g1'), 'G016', 51)$$,
  '22023', 'invalid_group_candidate_filter', 'candidate limit has a bound');
select throws_ok($$select * from public.add_volunteer_group_member(pg_temp.fixture('g1'), pg_temp.fixture('missing'))$$,
  'P0002', 'volunteer_not_found', 'membership needs an existing Volunteer');

insert into pg_temp.group_fixture_ids
  select 'm1', id from public.add_volunteer_group_member(pg_temp.fixture('g1'), pg_temp.fixture('v1'));
insert into pg_temp.group_fixture_ids
  select 'm2', id from public.add_volunteer_group_member(pg_temp.fixture('g2'), pg_temp.fixture('v1'));
select throws_ok($$select * from public.add_volunteer_group_member(pg_temp.fixture('g1'), pg_temp.fixture('v1'))$$,
  '23505', 'group_membership_already_active', 'the same pair cannot have two active memberships');
select ok(not exists (select from public.search_volunteer_group_candidates(pg_temp.fixture('g1'), 'G016')
  where volunteer_id = pg_temp.fixture('v1')), 'a member already active in this group is excluded');
select ok(exists (select from public.search_volunteer_group_candidates(pg_temp.fixture('g3'), 'G016')
  where volunteer_id = pg_temp.fixture('v1')), 'membership in other groups does not affect candidacy');
select throws_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('g1'), 1)$$,
  '23514', 'group_revision_conflict', 'stale revision takes precedence over the archive membership guard');
select throws_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('g1'), 2)$$,
  '23514', 'group_has_active_memberships', 'archival rejects an active membership');
select throws_ok($$select * from public.end_volunteer_group_membership(pg_temp.fixture('g2'), pg_temp.fixture('m1'))$$,
  'P0002', 'group_membership_not_found', 'a membership from another group cannot be ended');
select throws_ok($$select * from public.list_volunteer_group_memberships(pg_temp.fixture('g2'), requested_after_id => pg_temp.fixture('m1'))$$,
  '22023', 'invalid_group_membership_cursor', 'an anchor from another group is rejected');
select ok((select ended_at >= started_at from public.end_volunteer_group_membership(pg_temp.fixture('g1'), pg_temp.fixture('m1'))),
  'finish stamps the exact occurrence with a coherent interval');

insert into pg_temp.group_fixture_ids
  select 'm3', id from public.add_volunteer_group_member(pg_temp.fixture('g1'), pg_temp.fixture('v1'));
select isnt(pg_temp.fixture('m1'), pg_temp.fixture('m3'), 'rejoin uses a new occurrence ID');
select throws_ok($$select * from public.end_volunteer_group_membership(pg_temp.fixture('g1'), pg_temp.fixture('m1'))$$,
  '23514', 'group_membership_already_ended', 'ending an already ended occurrence preserves the new one');
select is((select id from public.list_volunteer_group_memberships(pg_temp.fixture('g1'), 'active')),
  pg_temp.fixture('m3'), 'the active filter shows the reincorporation');
select is((select id from public.list_volunteer_group_memberships(pg_temp.fixture('g2'), 'active')),
  pg_temp.fixture('m2'), 'other group membership is unaffected');
select is((select revision from public.get_volunteer_group(pg_temp.fixture('g1'))), 2,
  'membership changes do not consume group revisions');

reset role;
update public.volunteers set full_name = 'Fixture G016 Renamed' where id = pg_temp.fixture('v1');
set local role authenticated;
select is((select volunteer_name from public.list_volunteer_group_memberships(pg_temp.fixture('g1'), 'ended')),
  'Fixture G016 Renamed', 'history projects the current name of the Volunteer');
select is((select array_agg(key order by key) from public.list_volunteer_group_memberships(
  pg_temp.fixture('g1'), 'ended') as member cross join lateral jsonb_object_keys(to_jsonb(member)) as key),
  array['ended_at', 'group_id', 'id', 'started_at', 'volunteer_id', 'volunteer_name'],
  'membership projection exposes only identifiers, current name and interval');
select lives_ok($$select * from public.end_volunteer_group_membership(pg_temp.fixture('g1'), pg_temp.fixture('m3'))$$,
  'finalizing the final active occurrence succeeds');
select is((select id from public.list_volunteer_group_memberships(pg_temp.fixture('g1'), 'ended', pg_temp.fixture('m3'), 1)),
  pg_temp.fixture('m1'), 'a finalized occurrence remains a cursor anchor');
select ok((select status = 'archived' and revision = 3 and archived_at = updated_at and updated_at >= created_at
  from public.archive_volunteer_group(pg_temp.fixture('g1'), 2)), 'archive sets terminal server timestamps and increments revision');
select is((select count(*) from public.list_volunteer_group_memberships(pg_temp.fixture('g1'), 'ended')),
  2::bigint, 'an archived group retains occurrence history');
select is((select status from public.get_volunteer_group(pg_temp.fixture('g1'))), 'archived', 'archived group detail stays readable');
select is((select array_agg(id) from public.list_volunteer_groups('G016', 'archived', requested_limit => 1)),
  array[pg_temp.fixture('g1')], 'archived group filter is applied before the limit');
select is((select array_agg(id) from public.list_volunteer_groups(U&'G016 \00C9lite %_\005C', 'active', requested_limit => 1)),
  array[pg_temp.fixture('g2')], 'active filter separates active and archived homonyms');
select throws_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('g1'), 2)$$,
  '23514', 'group_revision_conflict', 'stale revision wins over the archived state');
select throws_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('g1'), 3)$$,
  '23514', 'group_archived', 'archived group cannot be archived again');
select throws_ok($$select * from public.update_volunteer_group(pg_temp.fixture('g1'), 3, 'Changed')$$,
  '23514', 'group_archived', 'archived group cannot be edited');
select throws_ok($$select * from public.add_volunteer_group_member(pg_temp.fixture('g1'), pg_temp.fixture('v2'))$$,
  '23514', 'group_archived', 'archived group cannot add members');
select throws_ok($$select * from public.end_volunteer_group_membership(pg_temp.fixture('g1'), pg_temp.fixture('m3'))$$,
  '23514', 'group_archived', 'archived group cannot change memberships');
select throws_ok($$select * from public.search_volunteer_group_candidates(pg_temp.fixture('g1'), 'Fixture')$$,
  '23514', 'group_archived', 'archived group cannot search for candidates');

reset role;
select throws_ok($$update public.volunteer_groups set status = 'active' where id = pg_temp.fixture('g1')$$,
  '23514', 'group_archived', 'owner-level guard prevents unarchiving');
select throws_ok($$delete from public.volunteer_groups where id = pg_temp.fixture('g3')$$,
  '42501', 'group_delete_not_allowed', 'group deletion guard also protects empty groups');
select throws_ok($$delete from public.volunteer_group_memberships where id = pg_temp.fixture('m1')$$,
  '42501', 'group_membership_delete_not_allowed', 'history cannot be deleted through direct DML');
select throws_ok($$update public.volunteer_group_memberships set ended_at = null where id = pg_temp.fixture('m1')$$,
  '23514', 'group_membership_already_ended', 'owner-level guard keeps ended occurrences immutable');
select throws_ok($$update public.volunteer_group_memberships set started_at = started_at - interval '1 second'
  where id = pg_temp.fixture('m2')$$, '22023', 'group_membership_immutable_fields', 'membership start is immutable');
select throws_ok($$update public.volunteer_groups set revision = 99 where id = pg_temp.fixture('g2')$$,
  '22023', 'group_immutable_fields', 'group revision is server controlled');
select throws_matching($$insert into public.volunteer_group_memberships (group_id, volunteer_id)
  values (pg_temp.fixture('g2'), pg_temp.fixture('missing'))$$, 'violates foreign key constraint', 'FK rejects a missing Volunteer in direct DML');
select throws_matching($$insert into public.volunteer_group_memberships (group_id, volunteer_id)
  values (pg_temp.fixture('missing'), pg_temp.fixture('v1'))$$, 'violates foreign key constraint', 'FK rejects a missing group in direct DML');

-- Equal timestamps are synthetic to exercise both sides of the cursor tie-breaker.
alter table public.volunteer_groups disable trigger user;
alter table public.volunteer_group_memberships disable trigger user;
insert into pg_temp.group_fixture_ids values
  ('tie-group-1', '76300000-0000-4000-8000-000000000001'),
  ('tie-group-2', '76300000-0000-4000-8000-000000000002'),
  ('tie-group-3', '76300000-0000-4000-8000-000000000003'),
  ('tie-member-1', '76400000-0000-4000-8000-000000000001'),
  ('tie-member-2', '76400000-0000-4000-8000-000000000002'),
  ('tie-member-3', '76400000-0000-4000-8000-000000000003');
insert into public.volunteer_groups (id, name, created_at, updated_at) values
  (pg_temp.fixture('tie-group-1'), 'G016 Tie', '2025-01-01 UTC', '2025-01-01 UTC'),
  (pg_temp.fixture('tie-group-2'), 'G016 Tie', '2025-01-01 UTC', '2025-01-01 UTC'),
  (pg_temp.fixture('tie-group-3'), 'G016 Tie', '2024-01-01 UTC', '2024-01-01 UTC');
insert into public.volunteer_group_memberships (id, group_id, volunteer_id, started_at) values
  (pg_temp.fixture('tie-member-1'), pg_temp.fixture('tie-group-2'), pg_temp.fixture('v1'), '2025-01-01 UTC'),
  (pg_temp.fixture('tie-member-2'), pg_temp.fixture('tie-group-2'), pg_temp.fixture('v2'), '2025-01-01 UTC'),
  (pg_temp.fixture('tie-member-3'), pg_temp.fixture('tie-group-2'), pg_temp.fixture('v3'), '2024-01-01 UTC');
alter table public.volunteer_groups enable trigger user;
alter table public.volunteer_group_memberships enable trigger user;

set local role authenticated;
select lives_ok($$select * from public.update_volunteer_group(pg_temp.fixture('tie-group-1'), 1, 'Renamed anchor')$$,
  'renaming group can change filter match without changing its anchor');
select lives_ok($$select * from public.archive_volunteer_group(pg_temp.fixture('tie-group-1'), 2)$$,
  'archiving the renamed anchor succeeds');
select is((select array_agg(id) from public.list_volunteer_groups('G016 Tie', 'active', pg_temp.fixture('tie-group-1'), 1)),
  array[pg_temp.fixture('tie-group-2'), pg_temp.fixture('tie-group-3')],
  'group cursor ignores changed filters and resolves equal timestamps by ID');
select lives_ok($$select * from public.end_volunteer_group_membership(pg_temp.fixture('tie-group-2'), pg_temp.fixture('tie-member-1'))$$,
  'ending the membership can change filter match without moving its anchor');
select is((select array_agg(id) from public.list_volunteer_group_memberships(pg_temp.fixture('tie-group-2'), 'active', pg_temp.fixture('tie-member-1'), 1)),
  array[pg_temp.fixture('tie-member-2'), pg_temp.fixture('tie-member-3')],
  'membership cursor ignores ended anchor filter and resolves timestamp ties by ID');
select is((select array_agg(id) from public.list_volunteer_group_memberships(pg_temp.fixture('tie-group-2'), 'active', requested_limit => 1)),
  array[pg_temp.fixture('tie-member-2'), pg_temp.fixture('tie-member-3')], 'membership filtering precedes the page limit');

select results_eq($$select action, count(*) from public.audit_logs where
    (entity_type = 'volunteer_group' and entity_id in (pg_temp.fixture('g1'), pg_temp.fixture('g2')))
    or (entity_type = 'volunteer_group_membership' and entity_id in (pg_temp.fixture('m1'), pg_temp.fixture('m2'), pg_temp.fixture('m3')))
    group by action order by action collate "C"$$,
  $$values ('volunteer_group.archived'::text, 1::bigint), ('volunteer_group.created', 2),
    ('volunteer_group.updated', 1), ('volunteer_group_membership.ended', 2), ('volunteer_group_membership.started', 3)$$,
  'administrator sees exactly one event per successful mutation and none for rejections or no-ops');
select ok((select bool_and(actor_user_id = '00000000-0000-4000-8000-000000000004'
  and metadata = '{}'::jsonb and target_user_id is null and correlation_id is null
  and case action
    when 'volunteer_group.created' then entity_type = 'volunteer_group'
      and changed_fields = array['name', 'description', 'status'] and previous_state is null and new_state = 'active'
    when 'volunteer_group.updated' then entity_type = 'volunteer_group'
      and changed_fields = array['description'] and previous_state is null and new_state is null
    when 'volunteer_group.archived' then entity_type = 'volunteer_group'
      and changed_fields = array['status', 'archived_at'] and previous_state = 'active' and new_state = 'archived'
    when 'volunteer_group_membership.started' then entity_type = 'volunteer_group_membership'
      and changed_fields = array['group_id', 'volunteer_id', 'started_at'] and previous_state is null and new_state = 'active'
    when 'volunteer_group_membership.ended' then entity_type = 'volunteer_group_membership'
      and changed_fields = array['ended_at'] and previous_state = 'active' and new_state = 'ended'
    else false end is true)
  from public.audit_logs where entity_id in (pg_temp.fixture('g1'), pg_temp.fixture('g2'),
    pg_temp.fixture('m1'), pg_temp.fixture('m2'), pg_temp.fixture('m3'))),
  'audits record the JWT actor and technical state without copying payloads');

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated"}';
select is((select count(*) from public.audit_logs where entity_id = pg_temp.fixture('g1')), 0::bigint,
  'audit visibility remains governed by audit.read');

reset role;
alter table public.audit_logs add constraint test_groups_audit_failure
  check (action not in ('volunteer_group.updated', 'volunteer_group_membership.started')) not valid;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';
select throws_matching($$select * from public.update_volunteer_group(pg_temp.fixture('g3'), 1, 'Uncommitted')$$,
  'test_groups_audit_failure', 'audit failure propagates from an update');
select ok((select revision = 1 and name = 'G016 Elite ABC' from public.get_volunteer_group(pg_temp.fixture('g3'))),
  'failed update audit leaves revision and group unchanged');
select throws_matching($$select * from public.add_volunteer_group_member(pg_temp.fixture('g3'), pg_temp.fixture('v2'))$$,
  'test_groups_audit_failure', 'audit failure propagates from a membership insert');
select is((select count(*) from public.list_volunteer_group_memberships(pg_temp.fixture('g3'))), 0::bigint,
  'failed membership audit rolls back the inserted occurrence');
select is((select count(*) from public.audit_logs where entity_id = pg_temp.fixture('g3')), 1::bigint,
  'rolled-back writes do not leave audit events');

reset role;
select * from finish();
rollback;
