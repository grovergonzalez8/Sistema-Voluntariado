import { failure } from '@sistema-voluntariado/shared-kernel';

import {
  getProjectTaskFieldError,
  normalizeProjectTaskInput,
  projectTaskPriorities,
  projectTaskStatuses,
  type ProjectTaskInput,
  type ProjectTaskStatus,
} from '../domain/project-task';
import type {
  ProjectTaskGateway,
  ProjectTaskQuery,
  ProjectTaskReference,
  ProjectTaskVersion,
} from './project-task-gateway';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const invalidTask = {
  code: 'validation',
  message: 'Revisa los datos de la tarea.',
} as const;

function validReference(reference: ProjectTaskReference): boolean {
  return (
    uuidPattern.test(reference.projectId) && uuidPattern.test(reference.taskId)
  );
}

function validVersion(version: ProjectTaskVersion): boolean {
  return (
    validReference(version) &&
    Number.isInteger(version.revision) &&
    version.revision > 0 &&
    version.revision <= 2_147_483_647
  );
}

function validInput(input: ProjectTaskInput): boolean {
  return (
    (input.assignmentId === null || uuidPattern.test(input.assignmentId)) &&
    getProjectTaskFieldError(input) === null
  );
}

export class ProjectTaskService {
  public constructor(private readonly gateway: ProjectTaskGateway) {}

  public async list(projectId: string, query: ProjectTaskQuery = {}) {
    if (
      !uuidPattern.test(projectId) ||
      (query.afterTaskId !== undefined &&
        !uuidPattern.test(query.afterTaskId)) ||
      (typeof query.assignee === 'object' &&
        !uuidPattern.test(query.assignee.assignmentId)) ||
      (query.priority !== undefined &&
        !projectTaskPriorities.includes(query.priority)) ||
      (query.status !== undefined &&
        !projectTaskStatuses.includes(query.status))
    )
      return failure(invalidTask);
    return this.gateway.list(projectId, query);
  }

  public async get(reference: ProjectTaskReference) {
    return validReference(reference)
      ? this.gateway.get(reference)
      : failure(invalidTask);
  }

  public async create(projectId: string, input: ProjectTaskInput) {
    if (!uuidPattern.test(projectId) || !validInput(input))
      return failure(invalidTask);
    return this.gateway.create(projectId, normalizeProjectTaskInput(input));
  }

  public async update(version: ProjectTaskVersion, input: ProjectTaskInput) {
    if (!validVersion(version) || !validInput(input))
      return failure(invalidTask);
    return this.gateway.update(version, normalizeProjectTaskInput(input));
  }

  public async transition(
    version: ProjectTaskVersion,
    status: ProjectTaskStatus,
  ) {
    if (!validVersion(version) || !projectTaskStatuses.includes(status))
      return failure(invalidTask);
    return this.gateway.transition(version, status);
  }
}
