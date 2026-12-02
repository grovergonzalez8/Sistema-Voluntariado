export const groupStatuses = ['active', 'archived'] as const;
export const membershipStatuses = ['active', 'ended'] as const;

export type GroupStatus = (typeof groupStatuses)[number];
export type MembershipStatus = (typeof membershipStatuses)[number];

export interface GroupSummary {
  readonly id: string;
  readonly name: string;
  readonly status: GroupStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface VolunteerGroup extends GroupSummary {
  readonly description: string | null;
  readonly revision: number;
}

export interface GroupCandidate {
  readonly volunteerId: string;
  readonly volunteerName: string;
}

export interface GroupMembership extends GroupCandidate {
  readonly id: string;
  readonly groupId: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export interface GroupDetails {
  readonly name: string;
  readonly description: string | null;
}

export function canonicalGroupText(value: string) {
  return value.replace(/\s+/gu, ' ').trim();
}

export function isGroupText(value: string, max: number) {
  return (
    !value.includes(String.fromCharCode(0)) &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    Array.from(value).length <= max
  );
}

export function isGroupId(value: string) {
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(value);
}
