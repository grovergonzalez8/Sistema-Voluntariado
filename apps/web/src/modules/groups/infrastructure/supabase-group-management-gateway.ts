import {
  failure,
  success,
  type AppErrorCode,
} from '@sistema-voluntariado/shared-kernel';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import type { Database } from '../../../shared/infrastructure/supabase/database.types';
import type {
  GroupManagementGateway,
  GroupQuery,
  GroupVersion,
  MembershipQuery,
} from '../application/group-management-gateway';
import {
  groupStatuses,
  type GroupDetails,
  type GroupSummary,
} from '../domain/volunteer-group';

const pageSize = 50;
const candidateLimit = 20;
const timestamp = z.iso.datetime({ offset: true });
const summary = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1),
  status: z.enum(groupStatuses),
  created_at: timestamp,
  updated_at: timestamp,
  archived_at: timestamp.nullable(),
});
const group = summary.extend({
  description: z.string().nullable(),
  revision: z.int().min(1).max(2_147_483_647),
});
const candidate = z.strictObject({
  volunteer_id: z.uuid(),
  volunteer_name: z.string().min(1),
});
const membership = candidate.extend({
  id: z.uuid(),
  group_id: z.uuid(),
  started_at: timestamp,
  ended_at: timestamp.nullable(),
});

const knownErrors = new Map<string, AppErrorCode>([
  ['23514:group_revision_conflict', 'group-stale'],
  ['23514:group_has_active_memberships', 'group-active-memberships'],
  ['23514:group_archived', 'group-archived'],
  ['23514:group_membership_already_ended', 'group-member-ended'],
  ['23505:group_membership_already_active', 'group-member-active'],
]);

function rpcFailure(
  error: { code: string; message: string },
  isMutation = false,
) {
  const code = knownErrors.get(error.code + ':' + error.message);
  if (code) return safeFailure(code);
  if (error.code === '42501' || error.code === 'PGRST301')
    return safeFailure('forbidden');
  if (error.code === 'P0002') return safeFailure('not-found');
  if (error.code === '22023') return safeFailure('validation');
  return invalidResponse(isMutation);
}

function safeFailure(code: AppErrorCode) {
  return failure({
    code,
    message: 'The group operation could not be confirmed.',
  });
}

function invalidResponse(isMutation = false) {
  return safeFailure(isMutation ? 'mutation-uncertain' : 'unexpected');
}

function validSummary(row: z.infer<typeof summary>) {
  return (row.status === 'archived') === (row.archived_at !== null);
}

function mapSummary(row: z.infer<typeof summary>): GroupSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

function mapCandidate(row: z.infer<typeof candidate>) {
  return { volunteerId: row.volunteer_id, volunteerName: row.volunteer_name };
}

function mapMembership(row: z.infer<typeof membership>) {
  return {
    ...mapCandidate(row),
    id: row.id,
    groupId: row.group_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

function groupResult(
  data: unknown,
  expected: (row: z.infer<typeof group>) => boolean,
  isMutation = false,
) {
  const parsed = z.tuple([group]).safeParse(data);
  if (
    !parsed.success ||
    !validSummary(parsed.data[0]) ||
    !expected(parsed.data[0])
  )
    return invalidResponse(isMutation);
  const [row] = parsed.data;
  return success({
    ...mapSummary(row),
    description: row.description,
    revision: row.revision,
  });
}

function membershipResult(
  data: unknown,
  groupId: string,
  matches: (row: z.infer<typeof membership>) => boolean,
) {
  const parsed = z.tuple([membership]).safeParse(data);
  if (
    !parsed.success ||
    parsed.data[0].group_id !== groupId.toLowerCase() ||
    !matches(parsed.data[0])
  )
    return invalidResponse(true);
  return success(mapMembership(parsed.data[0]));
}

function page<T extends { id: string }>(rows: readonly T[]) {
  const items = rows.slice(0, pageSize);
  return success({
    items,
    nextId: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null,
  });
}

function detailsArgs(input: GroupDetails) {
  return {
    requested_name: input.name,
    requested_description: input.description,
  };
}

function versionArgs(version: GroupVersion) {
  return {
    requested_group_id: version.groupId,
    expected_revision: version.revision,
  };
}

export class SupabaseGroupManagementGateway implements GroupManagementGateway {
  public constructor(private readonly client: SupabaseClient<Database>) {}

  public async list(query: GroupQuery) {
    const { data, error } = await this.client.rpc('list_volunteer_groups', {
      requested_status: query.status ?? null,
      requested_search: query.search === '' ? null : (query.search ?? null),
      requested_after_id: query.afterId ?? null,
      requested_limit: pageSize,
    });
    if (error) return rpcFailure(error);
    const parsed = z
      .array(summary)
      .max(pageSize + 1)
      .safeParse(data);
    if (
      !parsed.success ||
      parsed.data.some(
        (row) =>
          !validSummary(row) || (query.status && row.status !== query.status),
      )
    )
      return invalidResponse();
    return page(parsed.data.map(mapSummary));
  }

  public async get(groupId: string) {
    const { data, error } = await this.client.rpc('get_volunteer_group', {
      requested_group_id: groupId,
    });
    return error
      ? rpcFailure(error)
      : groupResult(data, (row) => row.id === groupId.toLowerCase());
  }

  public async create(input: GroupDetails) {
    const { data, error } = await this.client.rpc(
      'create_volunteer_group',
      detailsArgs(input),
    );
    return error
      ? rpcFailure(error, true)
      : groupResult(
          data,
          (row) => row.status === 'active' && row.revision === 1,
          true,
        );
  }

  public async update(version: GroupVersion, input: GroupDetails) {
    const { data, error } = await this.client.rpc('update_volunteer_group', {
      ...versionArgs(version),
      ...detailsArgs(input),
    });
    return error
      ? rpcFailure(error, true)
      : groupResult(
          data,
          (row) =>
            row.id === version.groupId.toLowerCase() &&
            row.status === 'active' &&
            [version.revision, version.revision + 1].includes(row.revision),
          true,
        );
  }

  public async archive(version: GroupVersion) {
    const { data, error } = await this.client.rpc(
      'archive_volunteer_group',
      versionArgs(version),
    );
    return error
      ? rpcFailure(error, true)
      : groupResult(
          data,
          (row) =>
            row.id === version.groupId.toLowerCase() &&
            row.status === 'archived' &&
            row.revision === version.revision + 1,
          true,
        );
  }

  public async listMemberships(groupId: string, query: MembershipQuery) {
    const { data, error } = await this.client.rpc(
      'list_volunteer_group_memberships',
      {
        requested_group_id: groupId,
        requested_status: query.status ?? null,
        requested_after_id: query.afterId ?? null,
        requested_limit: pageSize,
      },
    );
    if (error) return rpcFailure(error);
    const parsed = z
      .array(membership)
      .max(pageSize + 1)
      .safeParse(data);
    if (
      !parsed.success ||
      parsed.data.some(
        (row) =>
          row.group_id !== groupId.toLowerCase() ||
          (query.status !== undefined &&
            (row.ended_at === null) !== (query.status === 'active')),
      )
    )
      return invalidResponse();
    return page(parsed.data.map(mapMembership));
  }

  public async searchCandidates(groupId: string, search: string) {
    const { data, error } = await this.client.rpc(
      'search_volunteer_group_candidates',
      {
        requested_group_id: groupId,
        requested_search: search,
        requested_limit: candidateLimit,
      },
    );
    if (error) return rpcFailure(error);
    const parsed = z
      .array(candidate)
      .max(candidateLimit + 1)
      .safeParse(data);
    if (!parsed.success) return invalidResponse();
    return success({
      items: parsed.data.slice(0, candidateLimit).map(mapCandidate),
      hasMore: parsed.data.length > candidateLimit,
    });
  }

  public async addMember(groupId: string, volunteerId: string) {
    const { data, error } = await this.client.rpc(
      'add_volunteer_group_member',
      {
        requested_group_id: groupId,
        requested_volunteer_id: volunteerId,
      },
    );
    return error
      ? rpcFailure(error, true)
      : membershipResult(
          data,
          groupId,
          (row) =>
            row.ended_at === null &&
            row.volunteer_id === volunteerId.toLowerCase(),
        );
  }

  public async endMembership(groupId: string, membershipId: string) {
    const { data, error } = await this.client.rpc(
      'end_volunteer_group_membership',
      {
        requested_group_id: groupId,
        requested_membership_id: membershipId,
      },
    );
    return error
      ? rpcFailure(error, true)
      : membershipResult(
          data,
          groupId,
          (row) =>
            row.ended_at !== null && row.id === membershipId.toLowerCase(),
        );
  }
}
