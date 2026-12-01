import { createClient } from '@supabase/supabase-js';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  SupabaseProjectManagementGateway,
  SupabaseProjectTaskGateway,
} from '../../src/modules/projects';
import type { Database } from '../../src/shared/infrastructure/supabase/database.types';

const api = 'http://127.0.0.1:54321';
const rpc = api + '/rest/v1/rpc/';
const projectId = '10000000-0000-4000-8000-000000000001';
const taskId = '20000000-0000-4000-8000-000000000001';
const assignmentId = '30000000-0000-4000-8000-000000000001';
const reference = { projectId, taskId };
const version = { ...reference, revision: 1 };
const row = {
  assignment_id: null,
  created_at: '2026-11-28T03:00:00+00:00',
  description: null,
  due_on: '2026-11-28',
  id: taskId,
  priority: 'normal',
  project_id: projectId,
  revision: 1,
  status: 'pending',
  status_changed_at: '2026-11-28T03:00:00+00:00',
  title: 'Tarea sintética',
  updated_at: '2026-11-28T03:00:00+00:00',
};
const input = {
  assignmentId: null,
  description: null,
  dueOn: row.due_on,
  priority: 'normal',
  title: row.title,
} as const;
const handler = setupServer();
beforeAll(() => {
  handler.listen({ onUnhandledRequest: 'error' });
});
afterEach(() => {
  handler.resetHandlers();
});
afterAll(() => {
  handler.close();
});

function client() {
  return createClient<Database>(api, 'local-test-only-not-a-secret', {
    auth: { persistSession: false },
  });
}

describe('Project Tasks RPCs over Supabase HTTP', () => {
  it('sends the complete filters, takes the lookahead cursor and discards lookahead data', async () => {
    const rows = Array.from({ length: 51 }, (_, index) => ({
      ...row,
      id: row.id.slice(0, -3) + String(index + 1).padStart(3, '0'),
      overdue: true,
    }));
    const afterTaskId = rows[0]?.id;
    if (!afterTaskId) throw new Error('Missing fixture cursor');
    let body: unknown;
    handler.use(
      http.post(rpc + 'list_project_tasks', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(rows);
      }),
    );
    const gateway = new SupabaseProjectTaskGateway(client());
    const result = await gateway.list(projectId, {
      afterTaskId,
      assignee: { assignmentId },
      overdue: true,
      priority: 'high',
      status: 'pending',
    });
    expect(body).toEqual({
      requested_after_task_id: afterTaskId,
      requested_assignment_id: assignmentId,
      requested_limit: 50,
      requested_overdue: true,
      requested_priority: 'high',
      requested_project_id: projectId,
      requested_status: 'pending',
      requested_unassigned: false,
    });
    expect(result.ok && result.value.tasks).toHaveLength(50);
    expect(result.ok && result.value.nextTaskId).toBe(rows[49]?.id);
  });

  it('sends only editable fields on create and requires the revision for update and transition', async () => {
    const bodies: unknown[] = [];
    const operations = [
      'create_project_task',
      'update_project_task',
      'transition_project_task',
    ];
    handler.use(
      ...operations.map((name) =>
        http.post(rpc + name, async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json([row]);
        }),
      ),
    );
    const gateway = new SupabaseProjectTaskGateway(client());
    expect(await gateway.create(projectId, input)).toMatchObject({
      ok: true,
      value: { revision: 1, status: 'pending' },
    });
    expect(await gateway.update(version, input)).toMatchObject({
      ok: true,
      value: { id: taskId },
    });
    expect(await gateway.transition(version, 'in_progress')).toMatchObject({
      ok: true,
    });
    const editable = {
      requested_assignment_id: null,
      requested_description: null,
      requested_due_on: row.due_on,
      requested_priority: 'normal',
      requested_project_id: projectId,
      requested_title: row.title,
    };
    expect(bodies).toEqual([
      editable,
      { ...editable, expected_revision: 1, requested_task_id: taskId },
      {
        expected_revision: 1,
        requested_project_id: projectId,
        requested_status: 'in_progress',
        requested_task_id: taskId,
      },
    ]);
  });

  it.each([
    ['2026-11-29T03:59:59.999Z', false],
    ['2026-11-29T04:00:00.000Z', true],
  ] as const)(
    'preserves the server overdue flag and civil date at %s around La Paz midnight',
    async (instant, overdue) => {
      handler.use(
        http.post(rpc + 'get_project_task', async ({ request }) => {
          expect(await request.json()).toEqual({
            requested_project_id: projectId,
            requested_task_id: taskId,
          });
          return HttpResponse.json([{ ...row, overdue, updated_at: instant }]);
        }),
      );
      expect(
        await new SupabaseProjectTaskGateway(client()).get(reference),
      ).toMatchObject({
        ok: true,
        value: { dueOn: '2026-11-28', overdue, updatedAt: instant },
      });
    },
  );

  it.each([
    [{ project_id: assignmentId }, 'another project'],
    [{ id: assignmentId }, 'another task'],
    [{ overdue: null }, 'invalid overdue flag'],
    [{ due_on: '2026-02-30' }, 'invalid civil date'],
    [{ revision: 0 }, 'invalid revision'],
  ] as const)('rejects invalid projection %j (%s)', async (override, _case) => {
    handler.use(
      http.post(rpc + 'get_project_task', () =>
        HttpResponse.json([{ ...row, overdue: false, ...override }]),
      ),
    );
    expect(
      await new SupabaseProjectTaskGateway(client()).get(reference),
    ).toMatchObject({
      ok: false,
      error: { code: 'unexpected' },
    });
  });

  it.each([
    ['project_task_revision_conflict', '23514', 409, 'task-stale'],
    ['project_task_terminal', '23514', 409, 'conflict'],
    [
      'project_task_assignment_ineligible',
      '23514',
      409,
      'task-assignment-ineligible',
    ],
    ['project_task_invalid_transition', '23514', 409, 'conflict'],
    ['project_closed', '23514', 409, 'conflict'],
    ['permission_denied', '42501', 403, 'forbidden'],
    ['project_task_not_found', 'P0002', 404, 'not-found'],
    ['invalid_project_task_revision', '22023', 400, 'validation'],
    ['unrecognized_sensitive_text', 'XX000', 500, 'unexpected'],
  ] as const)(
    'maps %s through the RPC response without exposing its text',
    async (message, code, status, expected) => {
      handler.use(
        http.post(rpc + 'update_project_task', () =>
          HttpResponse.json(
            { code, details: 'internal details', hint: null, message },
            { status },
          ),
        ),
      );
      expect(
        await new SupabaseProjectTaskGateway(client()).update(version, input),
      ).toEqual({
        ok: false,
        error: {
          code: expected,
          message: 'No fue posible completar la operación de tareas.',
        },
      });
    },
  );

  it('keeps the close and assignment guards distinguishable through existing RPCs', async () => {
    handler.use(
      http.post(rpc + 'close_project', () =>
        HttpResponse.json(
          { code: '23514', message: 'project_has_open_tasks' },
          { status: 409 },
        ),
      ),
      http.post(rpc + 'finish_project_volunteer_assignment', () =>
        HttpResponse.json(
          { code: '23514', message: 'assignment_has_open_tasks' },
          { status: 409 },
        ),
      ),
    );
    const gateway = new SupabaseProjectManagementGateway(client());
    expect(await gateway.closeProject(projectId)).toMatchObject({
      ok: false,
      error: { code: 'project-open-tasks' },
    });
    expect(await gateway.endAssignment(assignmentId)).toMatchObject({
      ok: false,
      error: { code: 'assignment-open-tasks' },
    });
  });
});
