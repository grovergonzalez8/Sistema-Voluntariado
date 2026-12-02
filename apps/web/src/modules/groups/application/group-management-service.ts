import { failure } from '@sistema-voluntariado/shared-kernel';

import {
  canonicalGroupText,
  groupStatuses,
  isGroupId,
  isGroupText,
  membershipStatuses,
  type GroupDetails,
} from '../domain/volunteer-group';
import type {
  GroupManagementGateway,
  GroupQuery,
  GroupVersion,
  MembershipQuery,
} from './group-management-gateway';

const invalid = () =>
  failure({ code: 'validation', message: 'Invalid group input' });

function details(input: GroupDetails): GroupDetails | null {
  const name = canonicalGroupText(input.name);
  const description = canonicalGroupText(input.description ?? '') || null;
  return name &&
    isGroupText(name, 120) &&
    (!description || isGroupText(description, 1000))
    ? { name, description }
    : null;
}

function isVersion(version: GroupVersion) {
  return (
    isGroupId(version.groupId) &&
    Number.isInteger(version.revision) &&
    version.revision >= 1 &&
    version.revision <= 2_147_483_647
  );
}

export class GroupManagementService {
  public constructor(private readonly gateway: GroupManagementGateway) {}

  public async list(query: GroupQuery) {
    const search = canonicalGroupText(query.search ?? '');
    return isGroupText(search, 120) &&
      (query.afterId === undefined || isGroupId(query.afterId)) &&
      (query.status === undefined || groupStatuses.includes(query.status))
      ? this.gateway.list({ ...query, search })
      : invalid();
  }

  public async get(groupId: string) {
    return isGroupId(groupId) ? this.gateway.get(groupId) : invalid();
  }

  public async create(input: GroupDetails) {
    const canonical = details(input);
    return canonical ? this.gateway.create(canonical) : invalid();
  }

  public async update(version: GroupVersion, input: GroupDetails) {
    const canonical = details(input);
    return isVersion(version) && canonical
      ? this.gateway.update(version, canonical)
      : invalid();
  }

  public async archive(version: GroupVersion) {
    return isVersion(version) ? this.gateway.archive(version) : invalid();
  }

  public async listMemberships(groupId: string, query: MembershipQuery) {
    return isGroupId(groupId) &&
      (query.afterId === undefined || isGroupId(query.afterId)) &&
      (query.status === undefined || membershipStatuses.includes(query.status))
      ? this.gateway.listMemberships(groupId, query)
      : invalid();
  }

  public async searchCandidates(groupId: string, input: string) {
    const search = canonicalGroupText(input);
    return isGroupId(groupId) && search && isGroupText(search, 120)
      ? this.gateway.searchCandidates(groupId, search)
      : invalid();
  }

  public async addMember(groupId: string, volunteerId: string) {
    return isGroupId(groupId) && isGroupId(volunteerId)
      ? this.gateway.addMember(groupId, volunteerId)
      : invalid();
  }

  public async endMembership(groupId: string, membershipId: string) {
    return isGroupId(groupId) && isGroupId(membershipId)
      ? this.gateway.endMembership(groupId, membershipId)
      : invalid();
  }
}
