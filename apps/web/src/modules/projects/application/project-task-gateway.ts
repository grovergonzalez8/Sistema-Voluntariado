import type { Result } from '@sistema-voluntariado/shared-kernel';

import type {
  ProjectTask,
  ProjectTaskInput,
  ProjectTaskPriority,
  ProjectTaskRead,
  ProjectTaskStatus,
} from '../domain/project-task';

export interface ProjectTaskQuery {
  readonly afterTaskId?: string;
  readonly assignee?: { readonly assignmentId: string } | 'unassigned';
  readonly overdue?: boolean;
  readonly priority?: ProjectTaskPriority;
  readonly status?: ProjectTaskStatus;
}

export interface ProjectTaskPage {
  readonly tasks: readonly ProjectTaskRead[];
  readonly nextTaskId: string | null;
}

export interface ProjectTaskReference {
  readonly projectId: string;
  readonly taskId: string;
}

export interface ProjectTaskVersion extends ProjectTaskReference {
  readonly revision: number;
}

export interface ProjectTaskGateway {
  list(
    projectId: string,
    query: ProjectTaskQuery,
  ): Promise<Result<ProjectTaskPage>>;
  get(reference: ProjectTaskReference): Promise<Result<ProjectTaskRead>>;
  create(
    projectId: string,
    input: ProjectTaskInput,
  ): Promise<Result<ProjectTask>>;
  update(
    version: ProjectTaskVersion,
    input: ProjectTaskInput,
  ): Promise<Result<ProjectTask>>;
  transition(
    version: ProjectTaskVersion,
    status: ProjectTaskStatus,
  ): Promise<Result<ProjectTask>>;
}
