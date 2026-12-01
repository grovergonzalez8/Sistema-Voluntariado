import {
  failure,
  success,
  type AppErrorCode,
  type Result,
} from '@sistema-voluntariado/shared-kernel';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import type { Database } from '../../../shared/infrastructure/supabase/database.types';
import type {
  ProjectTaskGateway,
  ProjectTaskPage,
  ProjectTaskQuery,
  ProjectTaskReference,
  ProjectTaskVersion,
} from '../application/project-task-gateway';
import {
  isProjectTaskDate,
  projectTaskPriorities,
  projectTaskStatuses,
  type ProjectTask,
  type ProjectTaskInput,
  type ProjectTaskStatus,
} from '../domain/project-task';

const pageSize = 50;
const taskRowSchema = z.object({
  assignment_id: z.uuid().nullable(),
  created_at: z.iso.datetime({ offset: true }),
  description: z.string().nullable(),
  due_on: z.string().refine(isProjectTaskDate).nullable(),
  id: z.uuid(),
  priority: z.enum(projectTaskPriorities),
  project_id: z.uuid(),
  revision: z.int().min(1).max(2_147_483_647),
  status: z.enum(projectTaskStatuses),
  status_changed_at: z.iso.datetime({ offset: true }),
  title: z.string().min(1),
  updated_at: z.iso.datetime({ offset: true }),
});
const readRowSchema = taskRowSchema.extend({ overdue: z.boolean() });

const errorCodes = new Map<string, AppErrorCode>([
  ['invalid_project_task', 'validation'],
  ['invalid_project_task_cursor', 'validation'],
  ['invalid_project_task_filters', 'validation'],
  ['invalid_project_task_revision', 'validation'],
  ['invalid_project_task_status', 'validation'],
  ['permission_denied', 'forbidden'],
  ['project_closed', 'conflict'],
  ['project_not_found', 'not-found'],
  ['project_task_assignment_ineligible', 'task-assignment-ineligible'],
  ['project_task_invalid_transition', 'conflict'],
  ['project_task_not_found', 'not-found'],
  ['project_task_revision_conflict', 'task-stale'],
  ['project_task_terminal', 'conflict'],
]);

function rpcFailure(error: {
  readonly message: string;
  readonly code: string;
}) {
  return failure({
    code:
      errorCodes.get(error.message) ??
      (error.code === '42501' ? 'forbidden' : 'unexpected'),
    message: 'No fue posible completar la operación de tareas.',
  });
}

function invalidOutput() {
  return failure({
    code: 'unexpected',
    message: 'El servidor devolvió una tarea no válida.',
  });
}

function mapTask(row: z.infer<typeof taskRowSchema>): ProjectTask {
  return {
    assignmentId: row.assignment_id,
    createdAt: row.created_at,
    description: row.description,
    dueOn: row.due_on,
    id: row.id,
    priority: row.priority,
    projectId: row.project_id,
    revision: row.revision,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    title: row.title,
    updatedAt: row.updated_at,
  };
}

function matches(
  row: z.infer<typeof taskRowSchema>,
  projectId: string,
  taskId?: string,
): boolean {
  return (
    row.project_id === projectId.toLowerCase() &&
    (taskId === undefined || row.id === taskId.toLowerCase())
  );
}

function mapMutation(data: unknown, projectId: string, taskId?: string) {
  const parsed = z.tuple([taskRowSchema]).safeParse(data);
  if (!parsed.success || !matches(parsed.data[0], projectId, taskId))
    return invalidOutput();
  return success(mapTask(parsed.data[0]));
}

function editableArgs(input: ProjectTaskInput) {
  return {
    requested_assignment_id: input.assignmentId,
    requested_description: input.description,
    requested_due_on: input.dueOn,
    requested_priority: input.priority,
    requested_title: input.title,
  };
}

export class SupabaseProjectTaskGateway implements ProjectTaskGateway {
  public constructor(private readonly client: SupabaseClient<Database>) {}

  public async list(
    projectId: string,
    query: ProjectTaskQuery,
  ): Promise<Result<ProjectTaskPage>> {
    const { data, error } = await this.client.rpc('list_project_tasks', {
      requested_after_task_id: query.afterTaskId ?? null,
      requested_assignment_id:
        typeof query.assignee === 'object' ? query.assignee.assignmentId : null,
      requested_limit: pageSize,
      requested_overdue: query.overdue ?? false,
      requested_priority: query.priority ?? null,
      requested_project_id: projectId,
      requested_status: query.status ?? null,
      requested_unassigned: query.assignee === 'unassigned',
    });
    if (error) return rpcFailure(error);
    const parsed = z
      .array(readRowSchema)
      .max(pageSize + 1)
      .safeParse(data);
    if (!parsed.success || parsed.data.some((row) => !matches(row, projectId)))
      return invalidOutput();
    const tasks = parsed.data.slice(0, pageSize).map((row) => ({
      ...mapTask(row),
      overdue: row.overdue,
    }));
    return success({
      nextTaskId:
        parsed.data.length > pageSize ? (tasks.at(-1)?.id ?? null) : null,
      tasks,
    });
  }

  public async get({ projectId, taskId }: ProjectTaskReference) {
    const { data, error } = await this.client.rpc('get_project_task', {
      requested_project_id: projectId,
      requested_task_id: taskId,
    });
    if (error) return rpcFailure(error);
    const parsed = z.tuple([readRowSchema]).safeParse(data);
    if (!parsed.success || !matches(parsed.data[0], projectId, taskId))
      return invalidOutput();
    const [row] = parsed.data;
    return success({ ...mapTask(row), overdue: row.overdue });
  }

  public async create(projectId: string, input: ProjectTaskInput) {
    const { data, error } = await this.client.rpc('create_project_task', {
      ...editableArgs(input),
      requested_project_id: projectId,
    });
    return error ? rpcFailure(error) : mapMutation(data, projectId);
  }

  public async update(
    { projectId, taskId, revision }: ProjectTaskVersion,
    input: ProjectTaskInput,
  ) {
    const { data, error } = await this.client.rpc('update_project_task', {
      ...editableArgs(input),
      expected_revision: revision,
      requested_project_id: projectId,
      requested_task_id: taskId,
    });
    return error ? rpcFailure(error) : mapMutation(data, projectId, taskId);
  }

  public async transition(
    { projectId, taskId, revision }: ProjectTaskVersion,
    status: ProjectTaskStatus,
  ) {
    const { data, error } = await this.client.rpc('transition_project_task', {
      expected_revision: revision,
      requested_project_id: projectId,
      requested_status: status,
      requested_task_id: taskId,
    });
    return error ? rpcFailure(error) : mapMutation(data, projectId, taskId);
  }
}
