import { useTranslation } from 'react-i18next';

import { Button } from '@sistema-voluntariado/ui';

import type { ProjectTaskQuery } from '../application/project-task-gateway';
import type { ProjectVolunteerAssignment } from '../domain/project-assignment';
import {
  projectTaskPriorities,
  projectTaskStatuses,
} from '../domain/project-task';

interface ProjectTaskFiltersProps {
  readonly assignments: readonly ProjectVolunteerAssignment[];
  readonly assigneeLabel: (assignment: ProjectVolunteerAssignment) => string;
  readonly busy: boolean;
  readonly onChange: (query: ProjectTaskQuery) => void;
  readonly onRefresh: () => void;
  readonly query: ProjectTaskQuery;
}

export function ProjectTaskFilters({
  assignments,
  assigneeLabel,
  busy,
  onChange,
  onRefresh,
  query,
}: ProjectTaskFiltersProps) {
  const { t } = useTranslation();
  const { assignee, overdue, priority, status } = query;
  return (
    <div
      className="project-task-fields"
      role="group"
      aria-label={t('projects.tasks.filters')}
    >
      <div className="field">
        <label htmlFor="project-task-filter-status">
          {t('projects.tasks.filterStatus')}
        </label>
        <select
          id="project-task-filter-status"
          onChange={(event) => {
            const value = projectTaskStatuses.find(
              (item) => item === event.currentTarget.value,
            );
            const filters = { ...query };
            if (value === undefined) delete filters.status;
            else filters.status = value;
            onChange(filters);
          }}
          value={status ?? ''}
        >
          <option value="">{t('projects.tasks.all')}</option>
          {projectTaskStatuses.map((value) => (
            <option key={value} value={value}>
              {t(`projects.tasks.status.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="project-task-filter-priority">
          {t('projects.tasks.filterPriority')}
        </label>
        <select
          id="project-task-filter-priority"
          onChange={(event) => {
            const value = projectTaskPriorities.find(
              (item) => item === event.currentTarget.value,
            );
            const filters = { ...query };
            if (value === undefined) delete filters.priority;
            else filters.priority = value;
            onChange(filters);
          }}
          value={priority ?? ''}
        >
          <option value="">{t('projects.tasks.all')}</option>
          {projectTaskPriorities.map((value) => (
            <option key={value} value={value}>
              {t(`projects.tasks.priority.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="project-task-filter-assignee">
          {t('projects.tasks.filterAssignee')}
        </label>
        <select
          id="project-task-filter-assignee"
          onChange={(event) => {
            const value = event.currentTarget.value;
            const filters = { ...query };
            if (value === '') delete filters.assignee;
            else
              filters.assignee =
                value === 'unassigned' ? value : { assignmentId: value };
            onChange(filters);
          }}
          value={
            typeof assignee === 'object'
              ? assignee.assignmentId
              : (assignee ?? '')
          }
        >
          <option value="">{t('projects.tasks.all')}</option>
          <option value="unassigned">{t('projects.tasks.unassigned')}</option>
          {assignments.map((assignment) => (
            <option
              key={assignment.assignmentId}
              value={assignment.assignmentId}
            >
              {assigneeLabel(assignment)}
            </option>
          ))}
        </select>
      </div>
      <label className="project-task-overdue-filter">
        <input
          checked={overdue ?? false}
          onChange={(event) => {
            onChange({
              ...query,
              overdue: event.currentTarget.checked,
            });
          }}
          type="checkbox"
        />
        {t('projects.tasks.overdueOnly')}
      </label>
      <Button
        disabled={busy}
        onClick={() => {
          onRefresh();
        }}
      >
        {t('projects.tasks.refresh')}
      </Button>
    </div>
  );
}
