create function public.canonical_volunteer_group_text(value text)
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

create table public.volunteer_groups (
  id uuid primary key default extensions.gen_random_uuid(),
  name text not null,
  description text,
  status text not null default 'active',
  revision integer not null default 1,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  archived_at timestamptz,
  constraint volunteer_groups_name_valid check (
    char_length(name) between 1 and 120 and name = public.canonical_volunteer_group_text(name)
  ),
  constraint volunteer_groups_description_valid check (
    description is null or (
      char_length(description) between 1 and 1000
      and description = public.canonical_volunteer_group_text(description)
    )
  ),
  constraint volunteer_groups_status_valid check (status in ('active', 'archived')),
  constraint volunteer_groups_revision_valid check (revision > 0),
  constraint volunteer_groups_timestamps_valid check (
    updated_at >= created_at and (
      (status = 'active' and archived_at is null)
      or (status = 'archived' and archived_at is not null and archived_at = updated_at)
    )
  )
);

create table public.volunteer_group_memberships (
  id uuid primary key default extensions.gen_random_uuid(),
  group_id uuid not null references public.volunteer_groups (id) on delete restrict,
  volunteer_id uuid not null references public.volunteers (id) on delete restrict,
  started_at timestamptz not null default statement_timestamp(),
  ended_at timestamptz,
  constraint volunteer_group_memberships_timestamps_valid check (
    ended_at is null or ended_at >= started_at
  )
);

create index volunteer_groups_list_idx on public.volunteer_groups (created_at desc, id);
create index volunteer_group_memberships_list_idx
  on public.volunteer_group_memberships (group_id, started_at desc, id);
create index volunteer_group_memberships_volunteer_idx on public.volunteer_group_memberships (volunteer_id);
create unique index volunteer_group_memberships_active_idx
  on public.volunteer_group_memberships (group_id, volunteer_id) where ended_at is null;

alter table public.volunteer_groups enable row level security;
alter table public.volunteer_group_memberships enable row level security;
revoke all on table public.volunteer_groups, public.volunteer_group_memberships
  from public, anon, authenticated, service_role;

insert into public.permissions (code, description) values
  ('group.read', 'Read volunteer groups and membership history'),
  ('group.manage', 'Manage volunteer groups and memberships');

insert into public.role_permissions (role_id, permission_id)
select admin_role.id, permission.id
from public.roles as admin_role
cross join public.permissions as permission
where admin_role.code = 'administrator' and permission.code in ('group.read', 'group.manage');

create function public.assert_volunteer_group_access(requested_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
begin
  if not public.user_has_active_role(actor_id, 'administrator')
    or not public.user_has_permission(actor_id, requested_permission)
  then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
end;
$$;

create function public.lock_volunteer_group_mutation_access()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Identity administration locks this same account before changing status or roles.
  perform account.id from public.accounts as account
  where account.auth_user_id = (select auth.uid()) and account.status = 'active'
  for share;
  if not found then
    raise exception 'permission_denied' using errcode = '42501';
  end if;

  -- A separate statement sees role changes committed while waiting for the account.
  perform public.assert_volunteer_group_access('group.manage');
end;
$$;

create function public.lock_active_volunteer_group(requested_group_id uuid, expected_revision integer default null)
returns public.volunteer_groups
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_group public.volunteer_groups;
begin
  select group_row.* into current_group
  from public.volunteer_groups as group_row
  where group_row.id = requested_group_id
  for update;
  if not found then
    raise exception 'group_not_found' using errcode = 'P0002';
  end if;
  if expected_revision is not null and current_group.revision <> expected_revision then
    raise exception 'group_revision_conflict' using errcode = '23514';
  end if;
  if current_group.status = 'archived' then
    raise exception 'group_archived' using errcode = '23514';
  end if;
  return current_group;
end;
$$;

create function public.guard_volunteer_group_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'group_delete_not_allowed' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'archived' then
      raise exception 'group_archived' using errcode = '23514';
    end if;
    if row(new.id, new.created_at, new.updated_at, new.archived_at, new.revision)
      is distinct from row(old.id, old.created_at, old.updated_at, old.archived_at, old.revision)
    then
      raise exception 'group_immutable_fields' using errcode = '22023';
    end if;
  end if;

  new.name := public.canonical_volunteer_group_text(new.name);
  new.description := nullif(public.canonical_volunteer_group_text(new.description), '');
  if new.name is null or char_length(new.name) not between 1 and 120
    or char_length(new.description) > 1000
  then
    raise exception 'invalid_group_details' using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'active' or new.archived_at is not null then
      raise exception 'group_must_start_active' using errcode = '23514';
    end if;
    new.revision := 1;
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;

  if new.status = 'archived' then
    if row(new.name, new.description) is distinct from row(old.name, old.description) then
      raise exception 'group_archive_with_edit' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.volunteer_group_memberships as membership
      where membership.group_id = old.id and membership.ended_at is null
    ) then
      raise exception 'group_has_active_memberships' using errcode = '23514';
    end if;
  elsif row(new.name, new.description, new.status) is not distinct from row(old.name, old.description, old.status) then
    return null;
  end if;

  new.revision := old.revision + 1;
  new.updated_at := greatest(clock_timestamp(), old.updated_at);
  if new.status = 'archived' then
    new.archived_at := new.updated_at;
  end if;
  return new;
end;
$$;

create trigger volunteer_groups_guard_change
before insert or update or delete on public.volunteer_groups
for each row execute function public.guard_volunteer_group_change();

create function public.guard_volunteer_group_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  group_status text;
begin
  if tg_op = 'DELETE' then
    raise exception 'group_membership_delete_not_allowed' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if row(new.id, new.group_id, new.volunteer_id, new.started_at)
      is distinct from row(old.id, old.group_id, old.volunteer_id, old.started_at)
    then
      raise exception 'group_membership_immutable_fields' using errcode = '22023';
    end if;
    if old.ended_at is not null then
      raise exception 'group_membership_already_ended' using errcode = '23514';
    end if;
  end if;

  -- RPCs lock the parent before DML. Never acquire ancestor locks from child DML.
  select group_row.status into group_status
  from public.volunteer_groups as group_row where group_row.id = new.group_id;
  if group_status = 'archived' then
    raise exception 'group_archived' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if new.ended_at is not null then
      raise exception 'group_membership_must_start_active' using errcode = '23514';
    end if;
    new.started_at := clock_timestamp();
  elsif new.ended_at is null then
    return null;
  else
    new.ended_at := greatest(clock_timestamp(), old.started_at);
  end if;
  return new;
end;
$$;

create trigger volunteer_group_memberships_guard_change
before insert or update or delete on public.volunteer_group_memberships
for each row execute function public.guard_volunteer_group_membership_change();

-- Existing audit action/entity formats and the metadata CHECK already accept these events.
create function public.audit_volunteer_group_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_entity text;
  event_action text;
  fields_changed text[];
  previous_status text;
  next_status text;
begin
  if tg_relid = 'public.volunteer_groups'::regclass then
    event_entity := 'volunteer_group';
    if tg_op = 'INSERT' then
      event_action := 'volunteer_group.created';
      next_status := new.status;
      fields_changed := array['name', 'description', 'status'];
    elsif new.status = 'archived' then
      event_action := 'volunteer_group.archived';
      previous_status := old.status;
      next_status := new.status;
      fields_changed := array['status', 'archived_at'];
    else
      event_action := 'volunteer_group.updated';
      fields_changed := array_remove(array[
        case when new.name is distinct from old.name then 'name' end,
        case when new.description is distinct from old.description then 'description' end
      ], null);
    end if;
  else
    event_entity := 'volunteer_group_membership';
    if tg_op = 'INSERT' then
      event_action := 'volunteer_group_membership.started';
      next_status := 'active';
      fields_changed := array['group_id', 'volunteer_id', 'started_at'];
    else
      event_action := 'volunteer_group_membership.ended';
      previous_status := 'active';
      next_status := 'ended';
      fields_changed := array['ended_at'];
    end if;
  end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, changed_fields, previous_state, new_state, metadata
  ) values (
    (select auth.uid()), event_action, event_entity, new.id, fields_changed, previous_status, next_status, '{}'::jsonb
  );
  return new;
end;
$$;

create trigger volunteer_groups_audit_change
after insert or update on public.volunteer_groups
for each row execute function public.audit_volunteer_group_change();

create trigger volunteer_group_memberships_audit_change
after insert or update on public.volunteer_group_memberships
for each row execute function public.audit_volunteer_group_change();

create function public.list_volunteer_groups(
  requested_search text default null,
  requested_status text default null,
  requested_after_id uuid default null,
  requested_limit integer default 50
)
returns table (id uuid, name text, status text, created_at timestamptz, updated_at timestamptz, archived_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  search_term text := nullif(public.canonical_volunteer_group_text(requested_search), '');
  anchor_created_at timestamptz;
begin
  perform public.assert_volunteer_group_access('group.read');
  if requested_limit is null or requested_limit not between 1 and 100
    or requested_status not in ('active', 'archived') or char_length(search_term) > 120
  then
    raise exception 'invalid_group_list_filter' using errcode = '22023';
  end if;

  if requested_after_id is not null then
    select anchor.created_at into anchor_created_at
    from public.volunteer_groups as anchor where anchor.id = requested_after_id;
    if not found then
      raise exception 'invalid_group_cursor' using errcode = '22023';
    end if;
  end if;

  return query
  select group_row.id, group_row.name, group_row.status, group_row.created_at, group_row.updated_at, group_row.archived_at
  from public.volunteer_groups as group_row
  where (requested_status is null or group_row.status = requested_status)
    and (search_term is null or strpos(lower(group_row.name), lower(search_term)) > 0)
    and (requested_after_id is null or group_row.created_at < anchor_created_at
      or (group_row.created_at = anchor_created_at and group_row.id > requested_after_id))
  order by group_row.created_at desc, group_row.id
  limit requested_limit + 1;
end;
$$;

create function public.get_volunteer_group(requested_group_id uuid)
returns setof public.volunteer_groups
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_volunteer_group_access('group.read');
  return query select group_row.* from public.volunteer_groups as group_row
  where group_row.id = requested_group_id;
  if not found then
    raise exception 'group_not_found' using errcode = 'P0002';
  end if;
end;
$$;

create function public.create_volunteer_group(requested_name text, requested_description text default null)
returns setof public.volunteer_groups
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_volunteer_group_mutation_access();
  return query insert into public.volunteer_groups (name, description)
    values (requested_name, requested_description) returning *;
end;
$$;

create function public.update_volunteer_group(
  requested_group_id uuid, expected_revision integer, requested_name text, requested_description text default null
)
returns setof public.volunteer_groups
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_group public.volunteer_groups;
begin
  perform public.lock_volunteer_group_mutation_access();
  if expected_revision is null or expected_revision < 1 then
    raise exception 'invalid_group_revision' using errcode = '22023';
  end if;
  current_group := public.lock_active_volunteer_group(requested_group_id, expected_revision);

  return query update public.volunteer_groups as group_row
    set name = requested_name, description = requested_description
    where group_row.id = current_group.id returning group_row.*;
  if not found then
    -- The guard suppresses updates with canonically identical content.
    return next current_group;
  end if;
end;
$$;

create function public.archive_volunteer_group(requested_group_id uuid, expected_revision integer)
returns setof public.volunteer_groups
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_volunteer_group_mutation_access();
  if expected_revision is null or expected_revision < 1 then
    raise exception 'invalid_group_revision' using errcode = '22023';
  end if;
  perform public.lock_active_volunteer_group(requested_group_id, expected_revision);
  return query update public.volunteer_groups as group_row set status = 'archived'
    where group_row.id = requested_group_id returning group_row.*;
end;
$$;

create function public.list_volunteer_group_memberships(
  requested_group_id uuid,
  requested_status text default null,
  requested_after_id uuid default null,
  requested_limit integer default 50
)
returns table (id uuid, group_id uuid, volunteer_id uuid, volunteer_name text, started_at timestamptz, ended_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  anchor_started_at timestamptz;
begin
  perform public.assert_volunteer_group_access('group.read');
  if requested_limit is null or requested_limit not between 1 and 100
    or requested_status not in ('active', 'ended')
  then
    raise exception 'invalid_group_membership_filter' using errcode = '22023';
  end if;
  perform group_row.id from public.volunteer_groups as group_row where group_row.id = requested_group_id;
  if not found then
    raise exception 'group_not_found' using errcode = 'P0002';
  end if;

  if requested_after_id is not null then
    select anchor.started_at into anchor_started_at
    from public.volunteer_group_memberships as anchor
    where anchor.id = requested_after_id and anchor.group_id = requested_group_id;
    if not found then
      raise exception 'invalid_group_membership_cursor' using errcode = '22023';
    end if;
  end if;

  return query
  select membership.id, membership.group_id, membership.volunteer_id, volunteer.full_name, membership.started_at, membership.ended_at
  from public.volunteer_group_memberships as membership
  join public.volunteers as volunteer on volunteer.id = membership.volunteer_id
  where membership.group_id = requested_group_id
    and (requested_status is null or (membership.ended_at is null) = (requested_status = 'active'))
    and (requested_after_id is null or membership.started_at < anchor_started_at
      or (membership.started_at = anchor_started_at and membership.id > requested_after_id))
  order by membership.started_at desc, membership.id
  limit requested_limit + 1;
end;
$$;

create function public.search_volunteer_group_candidates(
  requested_group_id uuid, requested_search text, requested_limit integer default 20
)
returns table (volunteer_id uuid, volunteer_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  search_term text := public.canonical_volunteer_group_text(requested_search);
  group_status text;
begin
  perform public.assert_volunteer_group_access('group.manage');
  if search_term is null or char_length(search_term) not between 1 and 120
    or requested_limit is null or requested_limit not between 1 and 50
  then
    raise exception 'invalid_group_candidate_filter' using errcode = '22023';
  end if;
  select group_row.status into group_status
  from public.volunteer_groups as group_row where group_row.id = requested_group_id;
  if not found then
    raise exception 'group_not_found' using errcode = 'P0002';
  end if;
  if group_status = 'archived' then
    raise exception 'group_archived' using errcode = '23514';
  end if;

  return query
  select volunteer.id, volunteer.full_name from public.volunteers as volunteer
  where strpos(lower(volunteer.full_name), lower(search_term)) > 0
    and not exists (
      select 1 from public.volunteer_group_memberships as membership
      where membership.group_id = requested_group_id and membership.volunteer_id = volunteer.id and membership.ended_at is null
    )
  order by volunteer.full_name, volunteer.id
  limit requested_limit + 1;
end;
$$;

create function public.add_volunteer_group_member(requested_group_id uuid, requested_volunteer_id uuid)
returns table (id uuid, group_id uuid, volunteer_id uuid, volunteer_name text, started_at timestamptz, ended_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_volunteer_name text;
  conflicting_constraint text;
begin
  perform public.lock_volunteer_group_mutation_access();
  perform public.lock_active_volunteer_group(requested_group_id);

  select volunteer.full_name into current_volunteer_name
  from public.volunteers as volunteer where volunteer.id = requested_volunteer_id
  for key share;
  if not found then
    raise exception 'volunteer_not_found' using errcode = 'P0002';
  end if;

  begin
    return query insert into public.volunteer_group_memberships as membership (group_id, volunteer_id)
      values (requested_group_id, requested_volunteer_id)
      returning membership.id, membership.group_id, membership.volunteer_id, current_volunteer_name, membership.started_at, membership.ended_at;
  exception when unique_violation then
    get stacked diagnostics conflicting_constraint = constraint_name;
    if conflicting_constraint = 'volunteer_group_memberships_active_idx' then
      raise exception 'group_membership_already_active' using errcode = '23505';
    end if;
    raise;
  end;
end;
$$;

create function public.end_volunteer_group_membership(requested_group_id uuid, requested_membership_id uuid)
returns table (id uuid, group_id uuid, volunteer_id uuid, volunteer_name text, started_at timestamptz, ended_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_membership public.volunteer_group_memberships;
begin
  perform public.lock_volunteer_group_mutation_access();
  perform public.lock_active_volunteer_group(requested_group_id);

  select membership.* into current_membership
  from public.volunteer_group_memberships as membership
  where membership.id = requested_membership_id and membership.group_id = requested_group_id
  for update;
  if not found then
    raise exception 'group_membership_not_found' using errcode = 'P0002';
  end if;
  if current_membership.ended_at is not null then
    raise exception 'group_membership_already_ended' using errcode = '23514';
  end if;

  return query
  with ended as (
    update public.volunteer_group_memberships as membership set ended_at = clock_timestamp()
    where membership.id = current_membership.id returning membership.*
  )
  select ended.id, ended.group_id, ended.volunteer_id, volunteer.full_name, ended.started_at, ended.ended_at
  from ended join public.volunteers as volunteer on volunteer.id = ended.volunteer_id;
end;
$$;

revoke all on function
  public.canonical_volunteer_group_text(text),
  public.assert_volunteer_group_access(text),
  public.lock_volunteer_group_mutation_access(),
  public.lock_active_volunteer_group(uuid, integer),
  public.guard_volunteer_group_change(),
  public.guard_volunteer_group_membership_change(),
  public.audit_volunteer_group_change(),
  public.list_volunteer_groups(text, text, uuid, integer),
  public.get_volunteer_group(uuid),
  public.create_volunteer_group(text, text),
  public.update_volunteer_group(uuid, integer, text, text),
  public.archive_volunteer_group(uuid, integer),
  public.list_volunteer_group_memberships(uuid, text, uuid, integer),
  public.search_volunteer_group_candidates(uuid, text, integer),
  public.add_volunteer_group_member(uuid, uuid),
  public.end_volunteer_group_membership(uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.list_volunteer_groups(text, text, uuid, integer),
  public.get_volunteer_group(uuid),
  public.create_volunteer_group(text, text),
  public.update_volunteer_group(uuid, integer, text, text),
  public.archive_volunteer_group(uuid, integer),
  public.list_volunteer_group_memberships(uuid, text, uuid, integer),
  public.search_volunteer_group_candidates(uuid, text, integer),
  public.add_volunteer_group_member(uuid, uuid),
  public.end_volunteer_group_membership(uuid, uuid)
to authenticated;
