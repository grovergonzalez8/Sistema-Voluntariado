alter table public.project_volunteer_assignments
  add constraint project_volunteer_assignments_project_id_id_key
  unique (project_id, id);

-- Match ECMAScript whitespace independently of the database locale.
create function public.canonical_project_task_text(value text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select btrim(regexp_replace(
    value,
    U&'[\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF]+',
    ' ',
    'g'
  ));
$$;

revoke all on function public.canonical_project_task_text(text)
  from public, anon, authenticated;

create table public.project_tasks (
  id uuid primary key default extensions.gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  assignment_id uuid null,
  title text not null,
  description text null,
  priority text not null default 'normal',
  status text not null default 'pending',
  due_on date null,
  revision integer not null default 1,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  status_changed_at timestamptz not null default statement_timestamp(),
  constraint project_tasks_assignment_fk
    foreign key (project_id, assignment_id)
    references public.project_volunteer_assignments (project_id, id)
    on delete restrict,
  constraint project_tasks_title_valid check (
    char_length(title) between 1 and 120
    and title = public.canonical_project_task_text(title)
  ),
  constraint project_tasks_description_valid check (
    description is null or (
      char_length(description) between 1 and 1000
      and description = public.canonical_project_task_text(description)
    )
  ),
  constraint project_tasks_priority_valid check (priority in ('low', 'normal', 'high')),
  constraint project_tasks_status_valid check (
    status in ('pending', 'in_progress', 'completed', 'cancelled')
  ),
  constraint project_tasks_due_on_valid check (
    due_on between date '0001-01-01' and date '9999-12-31'
  ),
  constraint project_tasks_revision_valid check (revision > 0),
  constraint project_tasks_timestamps_valid check (
    created_at <= status_changed_at and status_changed_at <= updated_at
  )
);

create index project_tasks_list_idx on public.project_tasks (project_id, created_at desc, id);
create index project_tasks_open_idx on public.project_tasks (project_id)
  where status in ('pending', 'in_progress');
create index project_tasks_assignment_idx on public.project_tasks (project_id, assignment_id)
  where assignment_id is not null;

alter table public.project_tasks enable row level security;
revoke all on table public.project_tasks from public, anon, authenticated;

-- The exception is confined to Task audit events. Legacy actions retain their
-- original validator and audit visibility is unchanged.
alter table public.audit_logs
  drop constraint audit_logs_metadata_safe,
  add constraint audit_logs_metadata_safe check (
    case when entity_type = 'project_task' and action in (
      'project_task.created', 'project_task.updated', 'project_task.status_changed'
    ) then case when jsonb_typeof(metadata) = 'object' then (
      jsonb_typeof(metadata -> 'revision') = 'number'
      and metadata ->> 'revision' ~ '^[1-9][0-9]{0,9}$'
      and metadata -> 'revision' <= '2147483647'::jsonb
      and case when 'assignment_id' = any(changed_fields) then (
        metadata ?& array['previous_assignment_id', 'new_assignment_id']
        and metadata - array['revision', 'previous_assignment_id', 'new_assignment_id'] = '{}'::jsonb
        and (
          metadata -> 'previous_assignment_id' = 'null'::jsonb
          or metadata ->> 'previous_assignment_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        )
        and (
          metadata -> 'new_assignment_id' = 'null'::jsonb
          or metadata ->> 'new_assignment_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        )
        and metadata -> 'previous_assignment_id' is distinct from metadata -> 'new_assignment_id'
      ) else metadata - 'revision' = '{}'::jsonb end
    ) is true else false end
    else public.audit_metadata_is_safe(metadata) end
  );

-- Writers obtain authority and Project before any child row. The guard does
-- not acquire ancestor locks after the target row has already been locked.
create function public.guard_project_task_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_status text;
  changed_at timestamptz;
begin
  if tg_op = 'DELETE' then
    raise exception 'project_task_delete_not_allowed' using errcode = '42501';
  end if;

  select project.status into project_status
  from public.projects as project where project.id = new.project_id;
  if not found then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if project_status <> 'active' then
    raise exception 'project_closed' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' then
    if row(new.id, new.project_id, new.created_at, new.updated_at, new.status_changed_at, new.revision)
      is distinct from
      row(old.id, old.project_id, old.created_at, old.updated_at, old.status_changed_at, old.revision)
    then
      raise exception 'project_task_immutable_fields' using errcode = '22023';
    end if;
    if old.status in ('completed', 'cancelled') then
      raise exception 'project_task_terminal' using errcode = '23514';
    end if;
  end if;

  new.title := public.canonical_project_task_text(new.title);
  new.description := nullif(public.canonical_project_task_text(new.description), '');
  if new.title is null or char_length(new.title) not between 1 and 120
    or char_length(new.description) > 1000
    or new.priority is null or new.priority not in ('low', 'normal', 'high')
    or new.due_on not between date '0001-01-01' and date '9999-12-31'
  then
    raise exception 'invalid_project_task' using errcode = '22023';
  end if;

  changed_at := clock_timestamp();
  if tg_op = 'INSERT' then
    if new.status is distinct from 'pending' then
      raise exception 'project_task_must_start_pending' using errcode = '23514';
    end if;
    new.revision := 1;
    new.created_at := changed_at;
    new.updated_at := changed_at;
    new.status_changed_at := changed_at;
  else
    if new.status is distinct from old.status then
      if not coalesce(
        (old.status = 'pending' and new.status in ('in_progress', 'completed', 'cancelled'))
        or (old.status = 'in_progress' and new.status in ('pending', 'completed', 'cancelled')),
        false
      ) then
        raise exception 'project_task_invalid_transition' using errcode = '23514';
      end if;
      if row(new.title, new.description, new.priority, new.due_on, new.assignment_id)
        is distinct from row(old.title, old.description, old.priority, old.due_on, old.assignment_id)
      then
        raise exception 'project_task_transition_with_edit' using errcode = '23514';
      end if;
    elsif row(new.title, new.description, new.priority, new.due_on, new.assignment_id)
      is not distinct from row(old.title, old.description, old.priority, old.due_on, old.assignment_id)
    then
      return null;
    end if;
    new.revision := old.revision + 1;
    new.updated_at := greatest(changed_at, old.updated_at);
    if new.status is distinct from old.status then
      new.status_changed_at := new.updated_at;
    end if;
  end if;

  if new.status in ('pending', 'in_progress') and new.assignment_id is not null
    and not exists (
      select 1 from public.project_volunteer_assignments as assignment
      where assignment.id = new.assignment_id
        and assignment.project_id = new.project_id
        and assignment.ended_at is null
    )
  then
    raise exception 'project_task_assignment_ineligible' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_project_task_change() from public, anon, authenticated;

create trigger project_tasks_10_guard_change
before insert or update or delete on public.project_tasks
for each row execute function public.guard_project_task_change();

create function public.audit_project_task_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  fields_changed text[];
  event_action text;
  previous_status text;
  next_status text;
  previous_assignment_id uuid;
  event_metadata jsonb := jsonb_build_object('revision', new.revision);
begin
  if tg_op = 'INSERT' then
    event_action := 'project_task.created';
    next_status := new.status;
    fields_changed := array['project_id', 'title', 'description', 'priority', 'status', 'due_on'];
    if new.assignment_id is not null then
      fields_changed := array_append(fields_changed, 'assignment_id');
    end if;
  else
    previous_assignment_id := old.assignment_id;
    if new.status is distinct from old.status then
      event_action := 'project_task.status_changed';
      previous_status := old.status;
      next_status := new.status;
    else
      event_action := 'project_task.updated';
    end if;
    fields_changed := array_remove(array[
      case when new.title is distinct from old.title then 'title' end,
      case when new.description is distinct from old.description then 'description' end,
      case when new.priority is distinct from old.priority then 'priority' end,
      case when new.due_on is distinct from old.due_on then 'due_on' end,
      case when new.assignment_id is distinct from old.assignment_id then 'assignment_id' end,
      case when new.status is distinct from old.status then 'status' end
    ], null);
  end if;
  if 'assignment_id' = any(fields_changed) then
    event_metadata := event_metadata || jsonb_build_object(
      'previous_assignment_id', previous_assignment_id,
      'new_assignment_id', new.assignment_id
    );
  end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, changed_fields,
    previous_state, new_state, metadata
  )
  values (
    (select auth.uid()), event_action, 'project_task', new.id, fields_changed,
    previous_status, next_status, event_metadata
  );
  return new;
end;
$$;

revoke all on function public.audit_project_task_change() from public, anon, authenticated;

create trigger project_tasks_30_audit_change
after insert or update on public.project_tasks
for each row execute function public.audit_project_task_change();

create function public.lock_project_task_mutation_access(
  requested_project_id uuid,
  requested_assignment_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_status text;
begin
  perform public.lock_project_mutation_authority((select auth.uid()), requested_project_id);

  select project.status into project_status
  from public.projects as project
  where project.id = requested_project_id
  for update;
  if not found then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if project_status <> 'active' then
    raise exception 'project_closed' using errcode = '23514';
  end if;

  if requested_assignment_id is not null then
    perform assignment.id
    from public.project_volunteer_assignments as assignment
    where assignment.id = requested_assignment_id
      and assignment.project_id = requested_project_id
      and assignment.ended_at is null
    for share;
  end if;
end;
$$;

revoke all on function public.lock_project_task_mutation_access(uuid, uuid)
  from public, anon, authenticated;

-- Called only after the Project and any destination Assignment are locked.
create function public.lock_project_task_revision(
  requested_project_id uuid,
  requested_task_id uuid,
  expected_revision integer
)
returns public.project_tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_task public.project_tasks%rowtype;
begin
  select task.* into current_task
  from public.project_tasks as task
  where task.id = requested_task_id and task.project_id = requested_project_id
  for update;
  if not found then
    raise exception 'project_task_not_found' using errcode = 'P0002';
  end if;
  if expected_revision is null or expected_revision < 1 then
    raise exception 'invalid_project_task_revision' using errcode = '22023';
  end if;
  if current_task.revision <> expected_revision then
    raise exception 'project_task_revision_conflict' using errcode = '23514';
  end if;
  if current_task.status in ('completed', 'cancelled') then
    raise exception 'project_task_terminal' using errcode = '23514';
  end if;
  return current_task;
end;
$$;

revoke all on function public.lock_project_task_revision(uuid, uuid, integer)
  from public, anon, authenticated;

create function public.create_project_task(
  requested_project_id uuid,
  requested_title text,
  requested_description text default null,
  requested_priority text default 'normal',
  requested_due_on date default null,
  requested_assignment_id uuid default null
)
returns setof public.project_tasks
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_project_task_mutation_access(requested_project_id, requested_assignment_id);
  return query
  insert into public.project_tasks as task (project_id, title, description, priority, due_on, assignment_id)
  values (
    requested_project_id, requested_title, requested_description, requested_priority,
    requested_due_on, requested_assignment_id
  )
  returning task.*;
end;
$$;

create function public.update_project_task(
  requested_project_id uuid,
  requested_task_id uuid,
  expected_revision integer,
  requested_title text,
  requested_description text,
  requested_priority text,
  requested_due_on date,
  requested_assignment_id uuid
)
returns setof public.project_tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_task public.project_tasks%rowtype;
begin
  perform public.lock_project_task_mutation_access(requested_project_id, requested_assignment_id);
  current_task := public.lock_project_task_revision(
    requested_project_id, requested_task_id, expected_revision
  );
  return query
  update public.project_tasks as task
  set title = requested_title,
      description = requested_description,
      priority = requested_priority,
      due_on = requested_due_on,
      assignment_id = requested_assignment_id
  where task.id = current_task.id
  returning task.*;
  if not found then
    -- The guard suppressed a canonical no-op.
    return next current_task;
  end if;
end;
$$;

create function public.transition_project_task(
  requested_project_id uuid,
  requested_task_id uuid,
  expected_revision integer,
  requested_status text
)
returns setof public.project_tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_task public.project_tasks%rowtype;
begin
  perform public.lock_project_task_mutation_access(requested_project_id, null);
  current_task := public.lock_project_task_revision(
    requested_project_id, requested_task_id, expected_revision
  );
  if requested_status is null
    or requested_status not in ('pending', 'in_progress', 'completed', 'cancelled')
  then
    raise exception 'invalid_project_task_status' using errcode = '22023';
  end if;
  if requested_status = current_task.status then
    raise exception 'project_task_invalid_transition' using errcode = '23514';
  end if;
  return query
  update public.project_tasks as task set status = requested_status
  where task.id = current_task.id
  returning task.*;
end;
$$;

create function public.assert_project_task_read_access(requested_project_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
begin
  if actor_id is null or not (
    public.user_has_permission(actor_id, 'project.manage')
    or public.has_project_contextual_access(actor_id, requested_project_id, 'project.read_assigned')
  ) then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.projects as project where project.id = requested_project_id
  ) then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.assert_project_task_read_access(uuid)
  from public, anon, authenticated;

create function public.list_project_tasks(
  requested_project_id uuid,
  requested_status text default null,
  requested_priority text default null,
  requested_assignment_id uuid default null,
  requested_unassigned boolean default false,
  requested_overdue boolean default false,
  requested_after_task_id uuid default null,
  requested_limit integer default 50
)
returns table (
  id uuid, project_id uuid, assignment_id uuid, title text, description text,
  priority text, status text, due_on date, revision integer, created_at timestamptz,
  updated_at timestamptz, status_changed_at timestamptz, overdue boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  cursor_created_at timestamptz;
  today date := (statement_timestamp() at time zone 'America/La_Paz')::date;
begin
  perform public.assert_project_task_read_access(requested_project_id);
  if requested_status not in ('pending', 'in_progress', 'completed', 'cancelled')
    or requested_priority not in ('low', 'normal', 'high')
    or requested_limit is null or requested_limit not between 1 and 100
    or requested_unassigned is null or requested_overdue is null
    or (requested_unassigned and requested_assignment_id is not null)
  then
    raise exception 'invalid_project_task_filters' using errcode = '22023';
  end if;

  if requested_after_task_id is not null then
    select task.created_at into cursor_created_at from public.project_tasks as task
    where task.id = requested_after_task_id and task.project_id = requested_project_id;
    if not found then
      raise exception 'invalid_project_task_cursor' using errcode = '22023';
    end if;
  end if;

  return query
  select task.id, task.project_id, task.assignment_id, task.title, task.description,
    task.priority, task.status, task.due_on, task.revision, task.created_at,
    task.updated_at, task.status_changed_at, flags.overdue
  from public.project_tasks as task
  cross join lateral (
    select task.status in ('pending', 'in_progress')
      and task.due_on is not null and task.due_on < today as overdue
  ) as flags
  where task.project_id = requested_project_id
    and (requested_status is null or task.status = requested_status)
    and (requested_priority is null or task.priority = requested_priority)
    and (requested_assignment_id is null or task.assignment_id = requested_assignment_id)
    and (not requested_unassigned or task.assignment_id is null)
    and (not requested_overdue or flags.overdue)
    and (cursor_created_at is null or task.created_at < cursor_created_at
      or (task.created_at = cursor_created_at and task.id > requested_after_task_id))
  order by task.created_at desc, task.id
  -- One lookahead row signals another page. Pass the last displayed ID as cursor.
  limit requested_limit + 1;
end;
$$;

create function public.get_project_task(requested_project_id uuid, requested_task_id uuid)
returns table (
  id uuid, project_id uuid, assignment_id uuid, title text, description text,
  priority text, status text, due_on date, revision integer, created_at timestamptz,
  updated_at timestamptz, status_changed_at timestamptz, overdue boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_project_task_read_access(requested_project_id);
  return query
  select task.id, task.project_id, task.assignment_id, task.title, task.description,
    task.priority, task.status, task.due_on, task.revision, task.created_at,
    task.updated_at, task.status_changed_at,
    task.status in ('pending', 'in_progress') and task.due_on is not null
      and task.due_on < (statement_timestamp() at time zone 'America/La_Paz')::date
  from public.project_tasks as task
  where task.id = requested_task_id and task.project_id = requested_project_id;
  if not found then
    raise exception 'project_task_not_found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function
  public.create_project_task(uuid, text, text, text, date, uuid),
  public.update_project_task(uuid, uuid, integer, text, text, text, date, uuid),
  public.transition_project_task(uuid, uuid, integer, text),
  public.list_project_tasks(uuid, text, text, uuid, boolean, boolean, uuid, integer),
  public.get_project_task(uuid, uuid)
  from public, anon, authenticated;

grant execute on function
  public.create_project_task(uuid, text, text, text, date, uuid),
  public.update_project_task(uuid, uuid, integer, text, text, text, date, uuid),
  public.transition_project_task(uuid, uuid, integer, text),
  public.list_project_tasks(uuid, text, text, uuid, boolean, boolean, uuid, integer),
  public.get_project_task(uuid, uuid)
  to authenticated;

-- Preserve the existing signatures, ACLs, and blocker precedence.
create or replace function public.guard_project_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
    or new.created_at is distinct from old.created_at
  then
    raise exception 'project_immutable_fields' using errcode = '22023';
  end if;

  if old.status = 'closed' and new.status <> 'closed' then
    raise exception 'project_reopen_not_allowed' using errcode = '22023';
  end if;

  if old.status = 'active' and new.status = 'closed' and exists (
    select 1
    from public.project_volunteer_assignments as assignment
    where assignment.project_id = old.id
      and assignment.ended_at is null
  ) then
    raise exception 'project_has_active_assignments' using errcode = '23514';
  end if;

  if old.status = 'active' and new.status = 'closed' and exists (
    select 1
    from public.project_activities as activity
    where activity.project_id = old.id
      and activity.status = 'scheduled'
  ) then
    raise exception 'project_has_scheduled_activities' using errcode = '23514';
  end if;

  if old.status = 'active' and new.status = 'closed' and exists (
    select 1 from public.project_tasks as task
    where task.project_id = old.id and task.status in ('pending', 'in_progress')
  ) then
    raise exception 'project_has_open_tasks' using errcode = '23514';
  end if;

  return new;
end;
$$;

create or replace function public.guard_project_assignment_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_project_status text;
begin
  if tg_op = 'INSERT' then
    select project.status
    into current_project_status
    from public.projects as project
    where project.id = new.project_id
    for update;

    if current_project_status is null then
      raise exception 'project_not_found' using errcode = 'P0002';
    end if;
    if current_project_status <> 'active' then
      raise exception 'project_closed' using errcode = '23514';
    end if;
    if new.ended_at is not null then
      raise exception 'assignment_must_start_active' using errcode = '22023';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
    or new.project_id is distinct from old.project_id
    or new.volunteer_id is distinct from old.volunteer_id
    or new.started_at is distinct from old.started_at
    or new.created_at is distinct from old.created_at
  then
    raise exception 'assignment_immutable_fields' using errcode = '22023';
  end if;
  if old.ended_at is not null or new.ended_at is null then
    raise exception 'assignment_already_ended' using errcode = '23514';
  end if;
  if exists (
    select 1
    from public.project_activity_participations as participation
    inner join public.project_activities as activity
      on activity.id = participation.activity_id
    where participation.volunteer_id = old.volunteer_id
      and participation.ended_at is null
      and activity.project_id = old.project_id
      and activity.status = 'scheduled'
  ) then
    raise exception 'volunteer_has_scheduled_activity_participations'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from public.project_tasks as task
    where task.project_id = old.project_id
      and task.assignment_id = old.id
      and task.status in ('pending', 'in_progress')
  ) then
    raise exception 'assignment_has_open_tasks' using errcode = '23514';
  end if;

  return new;
end;
$$;

create or replace function public.close_project(requested_project_id uuid)
returns table (
  id uuid,
  name text,
  description text,
  status text,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  project_status text;
begin
  -- Use the authority lock before Project without granting contextual close.
  perform account.id
  from public.accounts as account
  where account.auth_user_id = actor_id and account.status = 'active'
  for share;

  if not found or not public.user_has_permission(actor_id, 'project.manage')
  then
    raise exception 'permission_denied' using errcode = '42501';
  end if;

  select project.status
  into project_status
  from public.projects as project
  where project.id = requested_project_id
  for update;

  if project_status is null then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if project_status = 'closed' then
    raise exception 'project_already_closed' using errcode = '23514';
  end if;

  return query
  update public.projects as project
  set status = 'closed'
  where project.id = requested_project_id
  returning
    project.id,
    project.name,
    project.description,
    project.status,
    project.created_at,
    project.updated_at;
end;
$$;
