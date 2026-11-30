begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

select ok(
  (select relrowsecurity from pg_class where oid = 'public.project_tasks'::regclass)
    and not exists (select 1 from pg_policy where polrelid = 'public.project_tasks'::regclass),
  'tasks have default-deny RLS'
);
select ok(
  not has_table_privilege('authenticated', 'public.project_tasks', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon', 'public.project_tasks', 'SELECT, INSERT, UPDATE, DELETE'),
  'client roles have no direct table privileges'
);
select is(
  (
    select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in (
        'create_project_task', 'update_project_task', 'transition_project_task',
        'get_project_task', 'list_project_tasks'
      )
      and prosecdef and proconfig = array['search_path=""']
      and has_function_privilege('authenticated', oid, 'execute')
      and not has_function_privilege('anon', oid, 'execute')
  ),
  5::bigint,
  'five RPCs have explicit authenticated ACL and empty definer search path'
);
select ok(
  not has_function_privilege('authenticated', 'public.guard_project_task_change()', 'execute')
    and not has_function_privilege('authenticated', 'public.audit_project_task_change()', 'execute')
    and not has_function_privilege(
      'authenticated', 'public.lock_project_task_revision(uuid,uuid,integer)', 'execute'
    )
    and not has_function_privilege(
      'authenticated', 'public.lock_project_task_mutation_access(uuid,uuid)', 'execute'
    )
    and not has_function_privilege(
      'authenticated', 'public.assert_project_task_read_access(uuid)', 'execute'
    )
    and not has_function_privilege(
      'authenticated', 'public.canonical_project_task_text(text)', 'execute'
    ),
  'internal Task functions cannot be called by clients'
);
select is(
  (select confdeltype::text from pg_constraint where conname = 'project_tasks_assignment_fk'),
  'r',
  'the composite assignment reference restricts deletion'
);

insert into public.projects (id, name) values
  ('74100000-0000-4000-8000-000000000001', 'Tasks project'),
  ('74100000-0000-4000-8000-000000000002', 'Tasks other project');
insert into public.volunteers (id, full_name) values
  ('74200000-0000-4000-8000-000000000001', 'Tasks volunteer A'),
  ('74200000-0000-4000-8000-000000000002', 'Tasks volunteer B');
insert into public.project_volunteer_assignments (id, project_id, volunteer_id) values
  ('74300000-0000-4000-8000-000000000001', '74100000-0000-4000-8000-000000000001', '74200000-0000-4000-8000-000000000001'),
  ('74300000-0000-4000-8000-000000000002', '74100000-0000-4000-8000-000000000001', '74200000-0000-4000-8000-000000000002'),
  ('74300000-0000-4000-8000-000000000003', '74100000-0000-4000-8000-000000000002', '74200000-0000-4000-8000-000000000001');

create temporary table task_test_ids (key text primary key, id uuid not null);
grant select, insert on task_test_ids to authenticated;

set local role anon;
select throws_ok(
  $$select * from public.list_project_tasks('74100000-0000-4000-8000-000000000001')$$,
  '42501', 'permission denied for function list_project_tasks', 'anon cannot execute reads'
);
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';

select throws_ok(
  $$select * from public.project_tasks$$,
  '42501', 'permission denied for table project_tasks', 'administrator must use RPC'
);
select throws_ok(
  $$select * from public.create_project_task('74100000-0000-4000-8000-000000000001', E' \t ')$$,
  '22023', 'invalid_project_task', 'blank titles are rejected'
);
select throws_ok(
  $$select * from public.create_project_task('74100000-0000-4000-8000-000000000001', U&'\00A0\FEFF')$$,
  '22023', 'invalid_project_task', 'Unicode whitespace alone is rejected independently of locale'
);
select throws_ok(
  $$select * from public.create_project_task('74100000-0000-4000-8000-000000000001', 'Bad date', requested_due_on => 'infinity')$$,
  '22023', 'invalid_project_task', 'infinite due date is rejected'
);
select throws_ok(
  $$select * from public.create_project_task(
    '74100000-0000-4000-8000-000000000001', 'Foreign',
    requested_assignment_id => '74300000-0000-4000-8000-000000000003'
  )$$,
  '23514', 'project_task_assignment_ineligible', 'assignment from another project is rejected'
);

insert into task_test_ids
select 'main', id from public.create_project_task(
  '74100000-0000-4000-8000-000000000001', E'  Task\tmain ', E'\n  ',
  requested_due_on => (statement_timestamp() at time zone 'America/La_Paz')::date - 1,
  requested_assignment_id => '74300000-0000-4000-8000-000000000001'
);
select results_eq(
  $$select title, description, priority, status, revision, overdue
    from public.get_project_task('74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'))$$,
  $$values ('Task main'::text, null::text, 'normal'::text, 'pending'::text, 1, true)$$,
  'create normalizes text, defaults to pending/normal and flags yesterday'
);
select throws_ok(
  $$select * from public.finish_project_volunteer_assignment('74300000-0000-4000-8000-000000000001')$$,
  '23514', 'assignment_has_open_tasks', 'assigned open task blocks finish'
);
insert into task_test_ids
select 'activity', id from public.create_project_activity(
  '74100000-0000-4000-8000-000000000001', 'Tasks regression activity',
  null, statement_timestamp(), null, null
);
select lives_ok(
  $$select * from public.create_project_activity_participation(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'activity'),
    '74200000-0000-4000-8000-000000000001'
  )$$,
  'legacy participation can still be created'
);
select throws_ok(
  $$select * from public.finish_project_volunteer_assignment('74300000-0000-4000-8000-000000000001')$$,
  '23514', 'volunteer_has_scheduled_activity_participations',
  'legacy participation blocker retains precedence over Task blocker'
);
select throws_ok(
  $$select * from public.close_project('74100000-0000-4000-8000-000000000001')$$,
  '23514', 'project_has_active_assignments', 'existing close blocker retains precedence'
);
select throws_ok(
  $$select * from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 1, 'pending'
  )$$,
  '23514', 'project_task_invalid_transition', 'same-state transition fails'
);
select throws_ok(
  $$select * from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 1, 'done'
  )$$,
  '22023', 'invalid_project_task_status', 'unknown state fails'
);
select is(
  (select revision from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 1, 'in_progress'
  )), 2, 'pending to in_progress increments revision'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 2, 'pending'
  )), 'pending', 'in_progress can return to pending'
);
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    1, 'Stale', null, 'high', null, '74300000-0000-4000-8000-000000000003'
  )$$,
  '23514', 'project_task_revision_conflict', 'stale revision wins even after returning to pending and with invalid assignee'
);
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000002', (select id from task_test_ids where key = 'main'),
    3, 'Cross task', null, 'normal', null, null
  )$$,
  'P0002', 'project_task_not_found', 'task UUID cannot be used under another project'
);
select is(
  (select revision from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    3, 'Task main', null, 'high', null, '74300000-0000-4000-8000-000000000002'
  )), 4, 'reassignment succeeds and increments once'
);
select is(
  (select status from public.complete_project_activity(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'activity')
  )), 'completed', 'completing activity releases the legacy participation blocker'
);
select ok(
  (select ended_at is not null from public.finish_project_volunteer_assignment('74300000-0000-4000-8000-000000000001')),
  'reassignment releases the previous assignment'
);
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    4, 'Task main', null, 'high', null, '74300000-0000-4000-8000-000000000001'
  )$$,
  '23514', 'project_task_assignment_ineligible', 'ended assignment cannot be selected'
);
select ok(
  (select assignment_id is null from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    4, 'Task main', null, 'high', null, null
  )),
  'unassignment succeeds'
);
select is(
  (select revision from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    5, '  Task  main ', ' ', 'high', null, null
  )), 5, 'a canonical no-op returns the current revision'
);

reset role;
alter table public.audit_logs add constraint test_force_task_audit_failure
  check (entity_type <> 'project_task') not valid;
set local role authenticated;
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    5, 'Rolled back', null, 'low', null, '74300000-0000-4000-8000-000000000002'
  )$$,
  '23514', 'new row for relation "audit_logs" violates check constraint "test_force_task_audit_failure"',
  'audit failure aborts the write'
);
select results_eq(
  $$select title, revision, assignment_id from public.get_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main')
  )$$,
  $$values ('Task main'::text, 5, null::uuid)$$,
  'failed audit leaves revision, content and assignment intact'
);
reset role;
alter table public.audit_logs drop constraint test_force_task_audit_failure;

select results_eq(
  $$select metadata from public.audit_logs where entity_type = 'project_task'
    and entity_id = (select id from task_test_ids where key = 'main')
    order by (metadata ->> 'revision')::integer$$,
  $$values
    ('{"revision":1,"previous_assignment_id":null,"new_assignment_id":"74300000-0000-4000-8000-000000000001"}'::jsonb),
    ('{"revision":2}'::jsonb), ('{"revision":3}'::jsonb),
    ('{"revision":4,"previous_assignment_id":"74300000-0000-4000-8000-000000000001","new_assignment_id":"74300000-0000-4000-8000-000000000002"}'::jsonb),
    ('{"revision":5,"previous_assignment_id":"74300000-0000-4000-8000-000000000002","new_assignment_id":null}'::jsonb)$$,
  'audit reconstructs initial assignment, reassignment and removal without free text or duplicate events'
);
select throws_ok(
  $$insert into public.audit_logs (action, entity_type, entity_id, changed_fields, metadata)
    values ('project.updated', 'project', gen_random_uuid(), array['name'], '{"revision":1}')$$,
  '23514', 'new row for relation "audit_logs" violates check constraint "audit_logs_metadata_safe"',
  'task metadata exception does not apply to legacy events'
);
select throws_ok(
  $$insert into public.audit_logs (action, entity_type, entity_id, changed_fields, metadata)
    values ('project_task.updated', 'project_task', gen_random_uuid(), array['assignment_id'],
      '{"revision":1,"previous_assignment_id":null,"new_assignment_id":"free text"}')$$,
  '23514', 'new row for relation "audit_logs" violates check constraint "audit_logs_metadata_safe"',
  'task assignment audit rejects non-UUID text'
);
select throws_ok(
  $$delete from public.project_tasks where id = (select id from task_test_ids where key = 'main')$$,
  '42501', 'project_task_delete_not_allowed', 'the task guard prohibits deletion'
);

set local role authenticated;
select ok(
  (select ended_at is not null from public.finish_project_volunteer_assignment('74300000-0000-4000-8000-000000000002')),
  'unassignment releases the destination assignment'
);
insert into task_test_ids
select 'close_activity', id from public.create_project_activity(
  '74100000-0000-4000-8000-000000000001', 'Tasks close regression activity',
  null, statement_timestamp(), null, null
);
select throws_ok(
  $$select * from public.close_project('74100000-0000-4000-8000-000000000001')$$,
  '23514', 'project_has_scheduled_activities', 'legacy activity blocker retains precedence over Task blocker'
);
select is(
  (select status from public.complete_project_activity(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'close_activity')
  )), 'completed', 'legacy activity can still complete'
);
select throws_ok(
  $$select * from public.close_project('74100000-0000-4000-8000-000000000001')$$,
  '23514', 'project_has_open_tasks', 'an unassigned open task still blocks close'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 5, 'completed'
  )), 'completed', 'pending can complete directly'
);
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    6, 'Completed edit', null, 'normal', null, null
  )$$,
  '23514', 'project_task_terminal', 'terminal edits fail'
);
select throws_ok(
  $$select * from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'), 6, 'pending'
  )$$,
  '23514', 'project_task_terminal', 'terminal reopen fails'
);

insert into task_test_ids
select 'history', id from public.create_project_task(
  '74100000-0000-4000-8000-000000000002', 'Historical assignee', requested_priority => 'high',
  requested_due_on => (statement_timestamp() at time zone 'America/La_Paz')::date - 1,
  requested_assignment_id => '74300000-0000-4000-8000-000000000003'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000002', (select id from task_test_ids where key = 'history'), 1, 'in_progress'
  )), 'in_progress', 'historical task can start'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000002', (select id from task_test_ids where key = 'history'), 2, 'cancelled'
  )), 'cancelled', 'in_progress can cancel'
);
select ok(
  (select ended_at is not null from public.finish_project_volunteer_assignment('74300000-0000-4000-8000-000000000003')),
  'terminal task does not block assignment finish'
);
select results_eq(
  $$select assignment_id, overdue from public.list_project_tasks(
    '74100000-0000-4000-8000-000000000002', requested_status => 'cancelled',
    requested_priority => 'high', requested_assignment_id => '74300000-0000-4000-8000-000000000003'
  )$$,
  $$values ('74300000-0000-4000-8000-000000000003'::uuid, false)$$,
  'terminal task keeps exact ended assignment and is never overdue'
);

insert into task_test_ids
select 'today', id from public.create_project_task(
  '74100000-0000-4000-8000-000000000001', 'Today',
  requested_due_on => (statement_timestamp() at time zone 'America/La_Paz')::date
);
select is(
  (select overdue from public.get_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'today')
  )), false, 'the deadline today is inclusive'
);
select is(
  (select count(*) from public.list_project_tasks(
    '74100000-0000-4000-8000-000000000001', requested_overdue => true
  )), 0::bigint, 'overdue filter excludes tasks due today and terminal tasks'
);
select results_eq(
  $$select id from public.list_project_tasks(
    '74100000-0000-4000-8000-000000000001',
    requested_after_task_id => (select id from task_test_ids where key = 'today'), requested_limit => 1
  )$$,
  $$select id from task_test_ids where key = 'main'$$,
  'cursor returns only later rows in project order'
);
select is(
  (select count(*) from public.list_project_tasks(
    '74100000-0000-4000-8000-000000000001', requested_limit => 1
  )), 2::bigint, 'one extra row is available for pagination lookahead'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'today'), 1, 'cancelled'
  )), 'cancelled', 'pending can cancel directly'
);

select ok(
  (select assignment_id is not null from public.assign_project_manager(
    '74100000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000007'
  )),
  'administrator assigns exact manager scope'
);
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000007","role":"authenticated"}';
select is(
  (select count(*) from public.list_project_tasks('74100000-0000-4000-8000-000000000001')),
  2::bigint, 'scoped manager can list'
);
select throws_ok(
  $$select * from public.list_project_tasks('74100000-0000-4000-8000-000000000002')$$,
  '42501', 'permission_denied', 'manager cannot read another project'
);
select throws_ok(
  $$select * from public.create_project_task('74100000-0000-4000-8000-000000000002', 'Out of scope')$$,
  '42501', 'permission_denied', 'manager cannot mutate another project'
);
select throws_ok(
  $$select * from public.close_project('74100000-0000-4000-8000-000000000001')$$,
  '42501', 'permission_denied', 'contextual authority does not grant close'
);
insert into task_test_ids select 'manager', id
from public.create_project_task('74100000-0000-4000-8000-000000000001', 'Manager task');
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'manager'), 1, 'in_progress'
  )), 'in_progress', 'manager can start a task in scope'
);
select is(
  (select status from public.transition_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'manager'), 2, 'completed'
  )), 'completed', 'in_progress can complete'
);
select is(
  (select count(*) from public.audit_logs where entity_type = 'project_task'),
  0::bigint, 'manager scope does not grant audit access'
);

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';
select is(
  (select status from public.close_project('74100000-0000-4000-8000-000000000001')),
  'closed', 'close succeeds once tasks and legacy blockers are resolved'
);
select is(
  (select name from public.update_project('74100000-0000-4000-8000-000000000001', 'Corrected closed name', null)),
  'Corrected closed name', 'closed project metadata retains existing edit contract'
);
select throws_ok(
  $$select * from public.create_project_task('74100000-0000-4000-8000-000000000001', 'Too late')$$,
  '23514', 'project_closed', 'closed project rejects task creation'
);
select throws_ok(
  $$select * from public.update_project_task(
    '74100000-0000-4000-8000-000000000001', (select id from task_test_ids where key = 'main'),
    6, 'Closed task attempt', null, 'normal', null, null
  )$$,
  '23514', 'project_closed', 'closed project rejects task editing'
);
select ok(
  (select count(*) > 0 from public.audit_logs where entity_type = 'project_task'),
  'administrator keeps audit.read visibility'
);

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000007","role":"authenticated"}';
select is(
  (select count(*) from public.list_project_tasks('74100000-0000-4000-8000-000000000001')),
  3::bigint, 'manager scope still reads closed project history'
);
reset role;
update public.accounts set status = 'suspended', status_changed_at = statement_timestamp()
where id = '10000000-0000-4000-8000-000000000007';
set local role authenticated;
select throws_ok(
  $$select * from public.list_project_tasks('74100000-0000-4000-8000-000000000001')$$,
  '42501', 'permission_denied', 'suspended manager cannot read task history'
);
reset role;

select * from finish();
rollback;
