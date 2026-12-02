import { createClient } from '@supabase/supabase-js';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import {
  GroupManagementService,
  SupabaseGroupManagementGateway,
} from '../../src/modules/groups';
import type { Database } from '../../src/shared/infrastructure/supabase/database.types';

const api = 'http://127.0.0.1:54321';
const rpc = api + '/rest/v1/rpc/';
const id = (index: number) =>
  '50000000-0000-4000-8000-' + String(index).padStart(12, '0');
const groupId = id(1);
const volunteerId = id(2);
const membershipId = id(3);
const instant = '2026-12-01T04:00:00+00:00';
const summary = {
  id: groupId,
  name: 'Élite %_',
  status: 'active',
  created_at: instant,
  updated_at: instant,
  archived_at: null,
};
const group = { ...summary, description: null, revision: 1 };
const candidate = {
  volunteer_id: volunteerId,
  volunteer_name: 'Volunteer Fixture',
};
const membership = {
  ...candidate,
  id: membershipId,
  group_id: groupId,
  started_at: instant,
  ended_at: null,
};
const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

function service() {
  return new GroupManagementService(
    new SupabaseGroupManagementGateway(
      createClient<Database>(api, 'local-test-only-not-a-secret', {
        auth: { persistSession: false },
      }),
    ),
  );
}

it('uses the exact payloads and minimal projections of all nine RPCs', async () => {
  const target = { requested_group_id: groupId };
  const fields = { requested_name: summary.name, requested_description: null };
  const version = { groupId, revision: 1 };
  const edits = { name: ' \uFEFFÉlite\u00A0%_  ', description: '  ' };
  const responses = {
    list_volunteer_groups: [summary, { ...summary, id: id(4) }],
    get_volunteer_group: [group],
    create_volunteer_group: [group],
    update_volunteer_group: [{ ...group, revision: 2 }],
    archive_volunteer_group: [
      { ...group, status: 'archived', revision: 2, archived_at: instant },
    ],
    list_volunteer_group_memberships: [membership],
    search_volunteer_group_candidates: [candidate],
    add_volunteer_group_member: [membership],
    end_volunteer_group_membership: [{ ...membership, ended_at: instant }],
  };
  const payloads: unknown[] = [];
  server.use(
    ...Object.entries(responses).map(([name, rows]) =>
      http.post(rpc + name, async ({ request }) => {
        payloads.push([name, await request.json()]);
        return HttpResponse.json(rows);
      }),
    ),
  );
  const groups = service();
  const list = await groups.list({
    search: ' Élite ',
    status: 'active',
    afterId: id(5),
  });
  expect(list.ok && list.value.items.map((row) => [row.id, row.name])).toEqual([
    [groupId, summary.name],
    [id(4), summary.name],
  ]);
  expect((await groups.get(groupId)).ok).toBe(true);
  expect((await groups.create(edits)).ok).toBe(true);
  expect((await groups.update(version, edits)).ok).toBe(true);
  expect((await groups.archive(version)).ok).toBe(true);
  expect(
    (
      await groups.listMemberships(groupId, {
        status: 'active',
        afterId: id(6),
      })
    ).ok,
  ).toBe(true);
  expect(
    await groups.searchCandidates(groupId, ' Volunteer  Fixture '),
  ).toEqual({
    ok: true,
    value: {
      items: [{ volunteerId, volunteerName: candidate.volunteer_name }],
      hasMore: false,
    },
  });
  expect((await groups.addMember(groupId, volunteerId)).ok).toBe(true);
  expect((await groups.endMembership(groupId, membershipId)).ok).toBe(true);
  expect(payloads).toEqual([
    [
      'list_volunteer_groups',
      {
        requested_after_id: id(5),
        requested_limit: 50,
        requested_search: 'Élite',
        requested_status: 'active',
      },
    ],
    ['get_volunteer_group', target],
    ['create_volunteer_group', fields],
    ['update_volunteer_group', { ...target, ...fields, expected_revision: 1 }],
    ['archive_volunteer_group', { ...target, expected_revision: 1 }],
    [
      'list_volunteer_group_memberships',
      {
        ...target,
        requested_status: 'active',
        requested_after_id: id(6),
        requested_limit: 50,
      },
    ],
    [
      'search_volunteer_group_candidates',
      { ...target, requested_search: 'Volunteer Fixture', requested_limit: 20 },
    ],
    [
      'add_volunteer_group_member',
      { ...target, requested_volunteer_id: volunteerId },
    ],
    [
      'end_volunteer_group_membership',
      { ...target, requested_membership_id: membershipId },
    ],
  ]);
});

it.each([false, true])(
  'consumes lookahead without exposing extra rows (more: %s)',
  async (more) => {
    const rows = (length: number) =>
      Array.from({ length: length + Number(more) }, (_, index) =>
        id(100 + index),
      );
    server.use(
      http.post(rpc + 'list_volunteer_groups', () =>
        HttpResponse.json(rows(50).map((rowId) => ({ ...summary, id: rowId }))),
      ),
      http.post(rpc + 'list_volunteer_group_memberships', () =>
        HttpResponse.json(
          rows(50).map((rowId) => ({ ...membership, id: rowId })),
        ),
      ),
      http.post(rpc + 'search_volunteer_group_candidates', () =>
        HttpResponse.json(
          rows(20).map((rowId) => ({ ...candidate, volunteer_id: rowId })),
        ),
      ),
    );
    const groups = service();
    for (const result of [
      await groups.list({}),
      await groups.listMemberships(groupId, {}),
    ]) {
      expect(result.ok && result.value.items).toHaveLength(50);
      expect(result.ok && result.value.nextId).toBe(more ? id(149) : null);
    }
    const candidates = await groups.searchCandidates(groupId, 'Fixture');
    expect(candidates.ok && candidates.value.items).toHaveLength(20);
    expect(candidates.ok && candidates.value.hasMore).toBe(more);
  },
);

it('rejects foreign tuples, private fields, and uncertain mutation responses', async () => {
  server.use(
    http.post(rpc + 'list_volunteer_group_memberships', () =>
      HttpResponse.json([{ ...membership, group_id: id(99) }]),
    ),
    http.post(rpc + 'search_volunteer_group_candidates', () =>
      HttpResponse.json([{ ...candidate, email: 'fixture@example.invalid' }]),
    ),
    http.post(rpc + 'end_volunteer_group_membership', () =>
      HttpResponse.json([{ ...membership, id: id(50), ended_at: instant }]),
    ),
    http.post(
      rpc + 'create_volunteer_group',
      () => new HttpResponse('proxy fixture', { status: 502 }),
    ),
    http.post(rpc + 'archive_volunteer_group', () =>
      HttpResponse.json(
        { code: '23514', message: 'group_has_active_memberships' },
        { status: 400 },
      ),
    ),
  );
  const groups = service();
  expect(await groups.listMemberships(groupId, {})).toMatchObject({
    ok: false,
    error: { code: 'unexpected' },
  });
  expect(await groups.searchCandidates(groupId, 'Fixture')).toMatchObject({
    ok: false,
    error: { code: 'unexpected' },
  });
  expect(await groups.endMembership(groupId, membershipId)).toMatchObject({
    ok: false,
    error: { code: 'mutation-uncertain' },
  });
  const create = await groups.create({ name: 'Fixture', description: null });
  expect(create).toMatchObject({
    ok: false,
    error: { code: 'mutation-uncertain' },
  });
  expect(JSON.stringify(create)).not.toContain('proxy fixture');
  expect(await groups.archive({ groupId, revision: 1 })).toMatchObject({
    ok: false,
    error: { code: 'group-active-memberships' },
  });
});

it('validates code points, NUL, malformed Unicode and revisions before RPC', async () => {
  const groups = service();
  for (const name of [
    '😀'.repeat(121),
    '\uFEFF\u00A0',
    'nul\u0000',
    'unpaired\uD800',
  ]) {
    expect(await groups.create({ name, description: null })).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  }
  expect(await groups.archive({ groupId, revision: 0 })).toMatchObject({
    ok: false,
    error: { code: 'validation' },
  });
  let payload: unknown;
  server.use(
    http.post(rpc + 'create_volunteer_group', async ({ request }) => {
      payload = await request.json();
      return HttpResponse.json([{ ...group, name: '😀'.repeat(120) }]);
    }),
  );
  expect(
    (
      await groups.create({
        name: '😀'.repeat(120),
        description: '😀'.repeat(1000),
      })
    ).ok,
  ).toBe(true);
  expect(payload).toEqual({
    requested_name: '😀'.repeat(120),
    requested_description: '😀'.repeat(1000),
  });
});
