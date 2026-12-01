import { success } from '@sistema-voluntariado/shared-kernel';
import { describe, expect, it, vi } from 'vitest';

import {
  getProjectTaskFieldError,
  isProjectTaskDate,
  normalizeProjectTaskInput,
  projectTaskStatuses,
  projectTaskTargets,
  type ProjectTask,
} from '../domain/project-task';
import type { ProjectTaskGateway } from './project-task-gateway';
import { ProjectTaskService } from './project-task-service';

const projectId = '10000000-0000-4000-8000-000000000001';
const taskId = '20000000-0000-4000-8000-000000000001';
const version = { projectId, revision: 7, taskId };
const input = {
  assignmentId: null,
  description: null,
  dueOn: null,
  priority: 'normal',
  title: 'Tarea sintética',
} as const;
const task: ProjectTask = {
  ...input,
  createdAt: '2026-11-29T14:00:00Z',
  id: taskId,
  projectId,
  revision: 8,
  status: 'pending',
  statusChangedAt: '2026-11-29T14:00:00Z',
  updatedAt: '2026-11-29T15:00:00Z',
};

function createGateway() {
  return {
    create: vi
      .fn<ProjectTaskGateway['create']>()
      .mockResolvedValue(success(task)),
    get: vi
      .fn<ProjectTaskGateway['get']>()
      .mockResolvedValue(success({ ...task, overdue: false })),
    list: vi
      .fn<ProjectTaskGateway['list']>()
      .mockResolvedValue(success({ nextTaskId: null, tasks: [] })),
    transition: vi
      .fn<ProjectTaskGateway['transition']>()
      .mockResolvedValue(success(task)),
    update: vi
      .fn<ProjectTaskGateway['update']>()
      .mockResolvedValue(success(task)),
  };
}

describe('Project Tasks contracts', () => {
  it('collapses ECMAScript whitespace and counts Unicode code points like PostgreSQL', () => {
    expect(
      normalizeProjectTaskInput({
        ...input,
        title: '\uFEFF Una\t\n\u00a0tarea \u3000',
        description: '\u2028 \u2003',
      }),
    ).toEqual({ ...input, title: 'Una tarea' });
    expect(
      getProjectTaskFieldError({ ...input, title: '🟢'.repeat(120) }),
    ).toBeNull();
    expect(
      getProjectTaskFieldError({ ...input, title: '🟢'.repeat(121) }),
    ).toBe('title');
    expect(
      getProjectTaskFieldError({ ...input, description: '🟢'.repeat(1000) }),
    ).toBeNull();
    expect(
      getProjectTaskFieldError({ ...input, description: '🟢'.repeat(1001) }),
    ).toBe('description');
    expect(
      normalizeProjectTaskInput({ ...input, title: 'a\u0085b' }).title,
    ).toBe('a\u0085b');
    expect(getProjectTaskFieldError({ ...input, title: '\u0000' })).toBe(
      'title',
    );
  });

  it.each([
    ['0001-01-01', true],
    ['2024-02-29', true],
    ['9999-12-31', true],
    ['0000-01-01', false],
    ['2025-02-29', false],
    ['2026-04-31', false],
    ['2026-1-02', false],
    ['2026-11-29T00:00:00Z', false],
    ['10000-01-01', false],
  ] as const)('validates civil date %s', (date, valid) => {
    expect(isProjectTaskDate(date)).toBe(valid);
  });

  it('offers the approved destinations from each status', () => {
    expect(projectTaskStatuses.map(projectTaskTargets)).toEqual([
      ['in_progress', 'completed', 'cancelled'],
      ['pending', 'completed', 'cancelled'],
      [],
      [],
    ]);
  });

  it('rejects invalid identity, assignee, date and revision before calling the RPC port', async () => {
    const gateway = createGateway();
    const service = new ProjectTaskService(gateway);
    const results = await Promise.all([
      service.list(projectId, { afterTaskId: 'wrong' }),
      service.get({ projectId: '', taskId }),
      service.create(projectId, { ...input, dueOn: '2026-02-30' }),
      service.create(projectId, { ...input, assignmentId: 'wrong' }),
      service.update({ ...version, revision: 0 }, input),
      service.transition({ ...version, revision: 2_147_483_648 }, 'completed'),
    ]);
    for (const result of results)
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'validation' },
      });
    for (const method of Object.values(gateway))
      expect(method).not.toHaveBeenCalled();
  });

  it('passes canonical fields, the exact tuple and captured revision to the gateway', async () => {
    const gateway = createGateway();
    const service = new ProjectTaskService(gateway);
    await service.update(version, {
      ...input,
      title: ' Tarea   sintética ',
      description: ' ',
    });
    expect(gateway.update).toHaveBeenCalledExactlyOnceWith(version, input);
    await service.transition(version, 'in_progress');
    expect(gateway.transition).toHaveBeenCalledExactlyOnceWith(
      version,
      'in_progress',
    );
  });
});
