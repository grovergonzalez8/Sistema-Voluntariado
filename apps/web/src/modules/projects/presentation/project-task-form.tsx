import { useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, Field } from '@sistema-voluntariado/ui';

import {
  isActiveProjectAssignment,
  type ProjectVolunteerAssignment,
} from '../domain/project-assignment';
import {
  getProjectTaskFieldError,
  projectTaskPriorities,
  type ProjectTask,
  type ProjectTaskFieldError,
  type ProjectTaskInput,
} from '../domain/project-task';

interface ProjectTaskFormProps {
  readonly assignments: readonly ProjectVolunteerAssignment[];
  readonly blocked: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (input: ProjectTaskInput) => void;
  readonly task: ProjectTask | 'create';
  readonly draft?: ProjectTaskInput | undefined;
}

export function ProjectTaskForm({
  assignments,
  blocked,
  busy,
  draft,
  onCancel,
  onSave,
  task,
}: ProjectTaskFormProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState<ProjectTaskInput>(
    () =>
      draft ??
      (task === 'create'
        ? {
            assignmentId: null,
            description: null,
            dueOn: null,
            priority: 'normal',
            title: '',
          }
        : {
            assignmentId: task.assignmentId,
            description: task.description,
            dueOn: task.dueOn,
            priority: task.priority,
            title: task.title,
          }),
  );
  const [error, setError] = useState<ProjectTaskFieldError | null>(null);
  const activeAssignments = assignments.filter(isActiveProjectAssignment);
  const selectedAssigneeIsMissing =
    input.assignmentId !== null &&
    !activeAssignments.some(
      (assignment) => assignment.assignmentId === input.assignmentId,
    );

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (blocked || busy || selectedAssigneeIsMissing) return;
    const invalidField = getProjectTaskFieldError(input);
    setError(invalidField);
    if (invalidField === null) onSave(input);
  };

  return (
    <form
      aria-labelledby="project-task-form-title"
      className="project-task-form"
      onSubmit={submit}
    >
      <h3 id="project-task-form-title">
        {t(
          task === 'create'
            ? 'projects.tasks.createAction'
            : 'projects.tasks.editTitle',
        )}
      </h3>
      <Field
        disabled={blocked || busy}
        error={
          error === 'title' ? t('projects.tasks.validation.title') : undefined
        }
        label={t('projects.tasks.name')}
        name="projectTaskTitle"
        onChange={(event) => {
          setInput({ ...input, title: event.currentTarget.value });
        }}
        required
        value={input.title}
      />
      <label className="field">
        <span>{t('projects.tasks.description')}</span>
        <textarea
          aria-describedby={
            error === 'description'
              ? 'project-task-description-error'
              : undefined
          }
          aria-invalid={error === 'description'}
          disabled={blocked || busy}
          name="projectTaskDescription"
          onChange={(event) => {
            setInput({ ...input, description: event.currentTarget.value });
          }}
          rows={3}
          value={input.description ?? ''}
        />
        {error === 'description' ? (
          <span
            className="field__error"
            id="project-task-description-error"
            role="alert"
          >
            {t('projects.tasks.validation.description')}
          </span>
        ) : null}
      </label>
      <div className="project-task-fields">
        <div className="field">
          <label htmlFor="project-task-priority">
            {t('projects.tasks.priorityLabel')}
          </label>
          <select
            id="project-task-priority"
            disabled={blocked || busy}
            name="projectTaskPriority"
            onChange={(event) => {
              const priority = projectTaskPriorities.find(
                (value) => value === event.currentTarget.value,
              );
              if (priority) setInput({ ...input, priority });
            }}
            value={input.priority}
          >
            {projectTaskPriorities.map((priority) => (
              <option key={priority} value={priority}>
                {t(`projects.tasks.priority.${priority}`)}
              </option>
            ))}
          </select>
        </div>
        <Field
          disabled={blocked || busy}
          error={
            error === 'dueOn' ? t('projects.tasks.validation.dueOn') : undefined
          }
          label={t('projects.tasks.dueOn')}
          name="projectTaskDueOn"
          onChange={(event) => {
            setInput({ ...input, dueOn: event.currentTarget.value || null });
          }}
          type="date"
          value={input.dueOn ?? ''}
        />
        <div className="field">
          <label htmlFor="project-task-assignee">
            {t('projects.tasks.assignee')}
          </label>
          <select
            id="project-task-assignee"
            disabled={blocked || busy}
            name="projectTaskAssignee"
            onChange={(event) => {
              setInput({
                ...input,
                assignmentId: event.currentTarget.value || null,
              });
            }}
            value={input.assignmentId ?? ''}
          >
            <option value="">{t('projects.tasks.unassigned')}</option>
            {selectedAssigneeIsMissing ? (
              <option disabled value={input.assignmentId}>
                {t('projects.tasks.assigneeUnavailable')}
              </option>
            ) : null}
            {activeAssignments.map((assignment) => (
              <option
                key={assignment.assignmentId}
                value={assignment.assignmentId}
              >
                {assignment.volunteerName}
              </option>
            ))}
          </select>
          {selectedAssigneeIsMissing ? (
            <span className="field__hint">
              {t('projects.tasks.errors.ineligible')}
            </span>
          ) : null}
        </div>
      </div>
      <div className="button-row">
        <Button
          busy={busy}
          disabled={blocked || busy || selectedAssigneeIsMissing}
          type="submit"
          variant="primary"
        >
          {busy ? t('common.saving') : t('projects.tasks.save')}
        </Button>
        <Button disabled={busy} onClick={onCancel} variant="secondary">
          {t('projects.tasks.cancelForm')}
        </Button>
      </div>
    </form>
  );
}
