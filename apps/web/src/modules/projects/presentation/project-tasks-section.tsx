import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  failure,
  type AppErrorCode,
  type Result,
} from '@sistema-voluntariado/shared-kernel';
import {
  Button,
  LoadingState,
  Notice,
  StatusBadge,
  TableRegion,
} from '@sistema-voluntariado/ui';

import type {
  ProjectTaskPage,
  ProjectTaskQuery,
} from '../application/project-task-gateway';
import type { ProjectTaskService } from '../application/project-task-service';
import {
  isActiveProjectAssignment,
  type ProjectVolunteerAssignment,
} from '../domain/project-assignment';
import {
  projectTaskTargets,
  type ProjectTask,
  type ProjectTaskInput,
  type ProjectTaskRead,
  type ProjectTaskStatus,
} from '../domain/project-task';
import { ProjectTaskFilters } from './project-task-filters';
import { ProjectTaskForm } from './project-task-form';

export interface ProjectTaskListAction {
  readonly filters?: ProjectTaskQuery;
}

interface ProjectTasksSectionProps {
  readonly listAction?: ProjectTaskListAction | undefined;
  readonly assignments: readonly ProjectVolunteerAssignment[];
  readonly canManage: boolean;
  readonly onRefreshDetail: () => Promise<void>;
  readonly projectId: string;
  readonly service: ProjectTaskService;
}

interface TaskConflict {
  readonly taskId: string;
  readonly current: ProjectTaskRead | null;
  readonly draft?: ProjectTaskInput | undefined;
}

interface ListRequest {
  readonly filters: ProjectTaskQuery;
  readonly cursors: readonly string[];
}

const taskFailure = {
  code: 'unexpected',
  message: 'No fue posible completar la operación de tareas.',
} as const;

const taskErrorKeys: Partial<Record<AppErrorCode, string>> = {
  conflict: 'projects.tasks.errors.conflict',
  forbidden: 'projects.tasks.errors.forbidden',
  'not-found': 'projects.tasks.errors.notFound',
  'task-assignment-ineligible': 'projects.tasks.errors.ineligible',
  'task-stale': 'projects.tasks.errors.stale',
  validation: 'projects.tasks.errors.validation',
};

export function ProjectTasksSection(props: ProjectTasksSectionProps) {
  return (
    <ProjectTasksForProject
      key={`${props.projectId}:${String(props.canManage)}`}
      {...props}
    />
  );
}

function ProjectTasksForProject({
  assignments,
  canManage,
  listAction,
  onRefreshDetail,
  projectId,
  service,
}: ProjectTasksSectionProps) {
  const { t, i18n } = useTranslation();
  const [request, setRequest] = useState<ListRequest>({
    filters: listAction?.filters ?? {},
    cursors: [],
  });
  const [lastListAction, setLastListAction] = useState(listAction);
  if (listAction !== lastListAction) {
    setLastListAction(listAction);
    setRequest({
      filters: listAction?.filters ?? request.filters,
      cursors: [],
    });
  }
  const [list, setList] = useState<{
    request: ListRequest;
    result: Result<ProjectTaskPage>;
  }>();
  const [editing, setEditing] = useState<ProjectTaskRead | 'create' | null>(
    null,
  );
  const [conflict, setConflict] = useState<TaskConflict | null>(null);
  const [restoredDraft, setRestoredDraft] = useState<ProjectTaskInput>();
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<AppErrorCode | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [writeDenied, setWriteDenied] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const isMounted = useCallback(() => mounted.current, []);
  const listResult = list?.request === request ? list.result : null;
  const page = listResult?.ok ? listResult.value : null;
  const mutable = canManage && !writeDenied && page !== null;
  const editingTerminal =
    editing !== null &&
    editing !== 'create' &&
    projectTaskTargets(editing.status).length === 0;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    let current = true;
    const afterTaskId = request.cursors.at(-1);
    const query = afterTaskId
      ? { ...request.filters, afterTaskId }
      : request.filters;
    const settle = (result: Result<ProjectTaskPage>) => {
      if (!current || !isMounted()) return;
      setList({ request, result });
      if (result.ok) {
        setEditing((current) => {
          if (current === null || current === 'create') return current;
          const confirmedTask = result.value.tasks.find(
            (task) => task.id === current.id,
          );
          if (
            !confirmedTask ||
            projectTaskTargets(confirmedTask.status).length > 0
          )
            return current;
          return current.status === confirmedTask.status
            ? current
            : { ...current, status: confirmedTask.status };
        });
      } else if (result.error.code === 'forbidden') {
        setEditing(null);
        setConflict(null);
        setRestoredDraft(undefined);
        setWriteDenied(true);
        void onRefreshDetail();
      }
    };
    void service.list(projectId, query).then(settle, () => {
      settle(failure(taskFailure));
    });
    return () => {
      current = false;
    };
  }, [isMounted, onRefreshDetail, projectId, request, service]);

  const setFilters = (filters: ProjectTaskQuery) => {
    setRequest({ cursors: [], filters });
  };
  const loadConflict = async (pendingConflict: TaskConflict) => {
    const latest = await service
      .get({ projectId, taskId: pendingConflict.taskId })
      .catch(() => failure(taskFailure));
    if (!isMounted()) return;
    if (latest.ok) {
      setError('task-stale');
      setConflict({ ...pendingConflict, current: latest.value });
    } else {
      setError(latest.error.code);
      if (
        latest.error.code === 'forbidden' ||
        latest.error.code === 'not-found'
      ) {
        setConflict(null);
        setRestoredDraft(undefined);
        if (latest.error.code === 'forbidden') setWriteDenied(true);
        await onRefreshDetail();
      }
    }
  };

  const refresh = async () => {
    if (inFlight.current) return;
    setFilters(request.filters);
    if (conflict?.current !== null) {
      await onRefreshDetail();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      await Promise.all([loadConflict(conflict), onRefreshDetail()]);
    } finally {
      if (isMounted()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  const openEditor = (task: ProjectTaskRead | 'create') => {
    setError(null);
    setSaved(false);
    setConflict(null);
    setRestoredDraft(undefined);
    setUncertain(false);
    setEditing(task);
  };

  const mutate = async (
    operation: () => Promise<Result<ProjectTask>>,
    task?: ProjectTaskRead,
    draft?: ProjectTaskInput,
  ) => {
    if (!mutable || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setSaved(false);
    setConflict(null);
    setUncertain(false);
    let mutationSettled = false;
    try {
      const result = await operation();
      if (!isMounted()) return;
      if (!result.ok && result.error.code === 'unexpected') {
        setUncertain(true);
        setEditing(null);
        setRequest({ filters: {}, cursors: [] });
        await onRefreshDetail();
        return;
      }
      mutationSettled = true;
      if (result.ok) {
        setEditing(null);
        setSaved(true);
        setRequest((current) => ({ ...current, cursors: [] }));
        await onRefreshDetail();
        return;
      }

      const { code } = result.error;
      setError(code);
      if (code === 'validation') return;
      if (code !== 'task-assignment-ineligible') setEditing(null);
      if (code === 'forbidden') setWriteDenied(true);
      setRequest((current) => ({ ...current, cursors: [] }));
      if (code === 'task-stale' && task) {
        const pendingConflict = { current: null, draft, taskId: task.id };
        setConflict(pendingConflict);
        await loadConflict(pendingConflict);
      } else {
        await onRefreshDetail();
      }
    } catch {
      if (!isMounted()) return;
      if (mutationSettled) setError('unexpected');
      else {
        setUncertain(true);
        setEditing(null);
        setRequest({ filters: {}, cursors: [] });
      }
    } finally {
      if (isMounted()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };

  const save = (input: ProjectTaskInput) => {
    if (editingTerminal) return;
    if (editing === 'create')
      void mutate(() => service.create(projectId, input));
    else if (editing) {
      const { id, revision } = editing;
      void mutate(
        () => service.update({ projectId, revision, taskId: id }, input),
        editing,
        input,
      );
    }
  };

  const transition = (task: ProjectTaskRead, status: ProjectTaskStatus) => {
    if (inFlight.current) return;
    if (
      projectTaskTargets(status).length === 0 &&
      !globalThis.confirm(t(`projects.tasks.confirm.${status}`))
    )
      return;
    void mutate(
      () =>
        service.transition(
          { projectId, revision: task.revision, taskId: task.id },
          status,
        ),
      task,
    );
  };

  const formatDate = (date: string) =>
    new Intl.DateTimeFormat(i18n.resolvedLanguage, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(`${date}T00:00:00Z`));

  const assigneeLabel = (assignment: ProjectVolunteerAssignment) =>
    isActiveProjectAssignment(assignment)
      ? assignment.volunteerName
      : t('projects.tasks.historicalAssignee', {
          name: assignment.volunteerName,
          date: formatDate(assignment.startedAt.slice(0, 10)),
        });

  const currentVersion = conflict?.current ?? null;
  const readError = listResult?.ok === false ? listResult.error.code : null;

  return (
    <section
      aria-labelledby="project-tasks-title"
      className="project-section"
      id="project-tasks"
      tabIndex={-1}
    >
      <div className="section-heading-content section-heading-content--actions">
        <h2 id="project-tasks-title">{t('projects.tasks.title')}</h2>
        {mutable && editing === null ? (
          <Button
            disabled={busy}
            onClick={() => {
              openEditor('create');
            }}
            variant="primary"
          >
            {t('projects.tasks.createAction')}
          </Button>
        ) : null}
      </div>
      <ProjectTaskFilters
        assignments={assignments}
        assigneeLabel={assigneeLabel}
        busy={busy}
        onChange={setFilters}
        onRefresh={() => {
          void refresh();
        }}
        query={request.filters}
      />
      {!listResult ? <LoadingState>{t('common.loading')}</LoadingState> : null}
      {readError ? (
        <Notice tone="error">
          {t(taskErrorKeys[readError] ?? 'projects.tasks.errors.load')}
        </Notice>
      ) : null}
      {error && error !== readError ? (
        <Notice tone="error">
          {t(taskErrorKeys[error] ?? 'common.resourceSaveError')}
        </Notice>
      ) : null}
      {saved ? (
        <Notice tone="success">{t('projects.tasks.saved')}</Notice>
      ) : null}
      {uncertain ? (
        <Notice tone="warning">{t('projects.tasks.errors.uncertain')}</Notice>
      ) : null}
      {mutable && conflict ? (
        <div className="project-subsection">
          {currentVersion ? (
            <p>
              {t('projects.tasks.currentVersion', {
                status: t(`projects.tasks.status.${currentVersion.status}`),
                title: currentVersion.title,
              })}
            </p>
          ) : null}
          {conflict.draft ? (
            <details>
              <summary>{t('projects.tasks.previousDraft')}</summary>
              <dl className="project-summary">
                <div>
                  <dt>{t('projects.tasks.name')}</dt>
                  <dd>{conflict.draft.title}</dd>
                </div>
                <div>
                  <dt>{t('projects.tasks.description')}</dt>
                  <dd>
                    {conflict.draft.description ?? t('common.notProvided')}
                  </dd>
                </div>
                <div>
                  <dt>{t('projects.tasks.priorityLabel')}</dt>
                  <dd>
                    {t(`projects.tasks.priority.${conflict.draft.priority}`)}
                  </dd>
                </div>
                <div>
                  <dt>{t('projects.tasks.dueOn')}</dt>
                  <dd>
                    {conflict.draft.dueOn
                      ? formatDate(conflict.draft.dueOn)
                      : t('common.notProvided')}
                  </dd>
                </div>
                <div>
                  <dt>{t('projects.tasks.assignee')}</dt>
                  <dd>
                    {conflict.draft.assignmentId
                      ? (assignments.find(
                          (assignment) =>
                            assignment.assignmentId ===
                            conflict.draft?.assignmentId,
                        )?.volunteerName ??
                        t('projects.tasks.assigneeReference', {
                          id: conflict.draft.assignmentId,
                        }))
                      : t('projects.tasks.unassigned')}
                  </dd>
                </div>
              </dl>
            </details>
          ) : null}
          {currentVersion &&
          projectTaskTargets(currentVersion.status).length > 0 ? (
            <div className="button-row">
              <Button
                disabled={busy}
                onClick={() => {
                  setRestoredDraft(undefined);
                  setEditing(currentVersion);
                }}
              >
                {t('projects.tasks.reviewVersion')}
              </Button>
              {editing === currentVersion &&
              conflict.draft &&
              restoredDraft === undefined ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setRestoredDraft(conflict.draft);
                  }}
                >
                  {t('projects.tasks.restoreDraft')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {editingTerminal ? (
        <Notice tone="info">{t('projects.tasks.editorTerminal')}</Notice>
      ) : null}
      {canManage && !writeDenied && editing !== null ? (
        <ProjectTaskForm
          assignments={assignments}
          blocked={
            editingTerminal ||
            !mutable ||
            (conflict !== null && editing !== currentVersion)
          }
          busy={busy}
          draft={restoredDraft}
          key={
            editing === 'create'
              ? 'create'
              : `${editing.id}:${String(editing.revision)}:${restoredDraft ? 'draft' : 'canonical'}`
          }
          onCancel={() => {
            setEditing(null);
          }}
          onSave={save}
          task={editing}
        />
      ) : null}
      {page?.tasks.length === 0 ? (
        <div className="empty-copy" role="status">
          <p>{t('projects.tasks.empty')}</p>
        </div>
      ) : null}
      {page && page.tasks.length > 0 ? (
        <TableRegion aria-label={t('projects.tasks.title')}>
          <table className="data-table project-tasks-table">
            <thead>
              <tr>
                <th>{t('projects.tasks.name')}</th>
                <th>{t('common.status')}</th>
                <th>{t('projects.tasks.priorityLabel')}</th>
                <th>{t('projects.tasks.dueOn')}</th>
                <th>{t('projects.tasks.assignee')}</th>
                <th>{t('projects.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {page.tasks.map((task) => {
                const targets = projectTaskTargets(task.status);
                const assignee = assignments.find(
                  (item) => item.assignmentId === task.assignmentId,
                );
                return (
                  <tr
                    className={
                      targets.length === 0
                        ? 'data-table__row--historical'
                        : undefined
                    }
                    key={task.id}
                  >
                    <td className="table-primary-cell">
                      <strong>{task.title}</strong>
                      {task.description ? (
                        <p className="muted project-task-description">
                          {task.description}
                        </p>
                      ) : null}
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          task.status === 'completed' ? 'success' : 'neutral'
                        }
                      >
                        {t(`projects.tasks.status.${task.status}`)}
                      </StatusBadge>
                    </td>
                    <td>{t(`projects.tasks.priority.${task.priority}`)}</td>
                    <td>
                      {task.dueOn ? (
                        <time dateTime={task.dueOn}>
                          {formatDate(task.dueOn)}
                        </time>
                      ) : (
                        t('common.notProvided')
                      )}
                      {task.overdue ? (
                        <StatusBadge tone="warning">
                          {t('projects.tasks.overdue')}
                        </StatusBadge>
                      ) : null}
                    </td>
                    <td>
                      {task.assignmentId === null
                        ? t('projects.tasks.unassigned')
                        : assignee
                          ? assigneeLabel(assignee)
                          : t('projects.tasks.assigneeReference', {
                              id: task.assignmentId,
                            })}
                    </td>
                    <td>
                      {mutable && targets.length > 0 ? (
                        <div className="button-row">
                          <Button
                            disabled={busy}
                            onClick={() => {
                              openEditor(task);
                            }}
                          >
                            {t('projects.tasks.editAction')}
                          </Button>
                          {targets.map((target) => (
                            <Button
                              disabled={busy || editing !== null}
                              key={target}
                              onClick={() => {
                                transition(task, target);
                              }}
                            >
                              {t(`projects.tasks.transition.${target}`)}
                            </Button>
                          ))}
                        </div>
                      ) : (
                        <StatusBadge tone="neutral">
                          {t('projects.tasks.readOnly')}
                        </StatusBadge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableRegion>
      ) : null}
      {page && (request.cursors.length > 0 || page.nextTaskId !== null) ? (
        <nav aria-label={t('projects.tasks.pagination')} className="pagination">
          <Button
            disabled={request.cursors.length === 0}
            onClick={() => {
              setRequest({ ...request, cursors: request.cursors.slice(0, -1) });
            }}
          >
            {t('projects.previous')}
          </Button>
          <Button
            disabled={page.nextTaskId === null}
            onClick={() => {
              if (page.nextTaskId)
                setRequest({
                  ...request,
                  cursors: [...request.cursors, page.nextTaskId],
                });
            }}
          >
            {t('projects.next')}
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
