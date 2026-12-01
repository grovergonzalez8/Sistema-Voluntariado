export const projectTaskStatuses = [
  'pending',
  'in_progress',
  'completed',
  'cancelled',
] as const;

export const projectTaskPriorities = ['low', 'normal', 'high'] as const;
export type ProjectTaskStatus = (typeof projectTaskStatuses)[number];
export type ProjectTaskPriority = (typeof projectTaskPriorities)[number];

export interface ProjectTaskInput {
  readonly assignmentId: string | null;
  readonly description: string | null;
  readonly dueOn: string | null;
  readonly priority: ProjectTaskPriority;
  readonly title: string;
}

export interface ProjectTask extends ProjectTaskInput {
  readonly createdAt: string;
  readonly id: string;
  readonly projectId: string;
  readonly revision: number;
  readonly status: ProjectTaskStatus;
  readonly statusChangedAt: string;
  readonly updatedAt: string;
}

export interface ProjectTaskRead extends ProjectTask {
  readonly overdue: boolean;
}

export function projectTaskTargets(
  status: ProjectTaskStatus,
): readonly ProjectTaskStatus[] {
  if (status === 'pending') return ['in_progress', 'completed', 'cancelled'];
  if (status === 'in_progress') return ['pending', 'completed', 'cancelled'];
  return [];
}

export function isProjectTaskDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000'))
    return false;
  const date = new Date(value + 'T00:00:00Z');
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export type ProjectTaskFieldError =
  'title' | 'description' | 'dueOn' | 'priority';

export function normalizeProjectTaskInput(
  input: ProjectTaskInput,
): ProjectTaskInput {
  const description = input.description?.replace(/\s+/gu, ' ').trim() ?? '';
  return {
    ...input,
    description: description === '' ? null : description,
    title: input.title.replace(/\s+/gu, ' ').trim(),
  };
}

export function getProjectTaskFieldError(
  input: ProjectTaskInput,
): ProjectTaskFieldError | null {
  const { title, description, dueOn, priority } =
    normalizeProjectTaskInput(input);
  if (!title || Array.from(title).length > 120 || title.includes('\u0000'))
    return 'title';
  if (
    description &&
    (Array.from(description).length > 1000 || description.includes('\u0000'))
  )
    return 'description';
  if (dueOn !== null && !isProjectTaskDate(dueOn)) return 'dueOn';
  if (!projectTaskPriorities.includes(priority)) return 'priority';
  return null;
}
