import type { Result } from '@sistema-voluntariado/shared-kernel';

import type {
  GroupCandidate,
  GroupDetails,
  GroupMembership,
  GroupStatus,
  GroupSummary,
  MembershipStatus,
  VolunteerGroup,
} from '../domain/volunteer-group';

export interface GroupVersion {
  readonly groupId: string;
  readonly revision: number;
}

export interface GroupQuery {
  readonly afterId?: string | undefined;
  readonly search?: string;
  readonly status?: GroupStatus | undefined;
}

export interface MembershipQuery {
  readonly afterId?: string | undefined;
  readonly status?: MembershipStatus;
}

export interface GroupPage<T> {
  readonly items: readonly T[];
  readonly nextId: string | null;
}

export interface GroupCandidates {
  readonly items: readonly GroupCandidate[];
  readonly hasMore: boolean;
}

export interface GroupManagementGateway {
  list(query: GroupQuery): Promise<Result<GroupPage<GroupSummary>>>;
  get(groupId: string): Promise<Result<VolunteerGroup>>;
  create(input: GroupDetails): Promise<Result<VolunteerGroup>>;
  update(
    version: GroupVersion,
    input: GroupDetails,
  ): Promise<Result<VolunteerGroup>>;
  archive(version: GroupVersion): Promise<Result<VolunteerGroup>>;
  listMemberships(
    groupId: string,
    query: MembershipQuery,
  ): Promise<Result<GroupPage<GroupMembership>>>;
  searchCandidates(
    groupId: string,
    search: string,
  ): Promise<Result<GroupCandidates>>;
  addMember(
    groupId: string,
    volunteerId: string,
  ): Promise<Result<GroupMembership>>;
  endMembership(
    groupId: string,
    membershipId: string,
  ): Promise<Result<GroupMembership>>;
}
