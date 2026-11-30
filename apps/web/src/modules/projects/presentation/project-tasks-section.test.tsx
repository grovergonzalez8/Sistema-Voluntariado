import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  failure,
  success,
  type Result,
} from '@sistema-voluntariado/shared-kernel';

import { createI18n } from '../../../app/providers/i18n';
import type {
  ProjectTaskGateway,
  ProjectTaskPage,
} from '../application/project-task-gateway';
import { ProjectTaskService } from '../application/project-task-service';
import type { ProjectVolunteerAssignment } from '../domain/project-assignment';
import type { ProjectTask, ProjectTaskRead } from '../domain/project-task';
import { ProjectTasksSection } from './project-tasks-section';

const projectId = '10000000-0000-4000-8000-000000000001';
const otherProjectId = '10000000-0000-4000-8000-000000000002';
const assignmentId = '20000000-0000-4000-8000-000000000001';
const otherAssignmentId = '20000000-0000-4000-8000-000000000002';
const endedAssignmentId = '20000000-0000-4000-8000-000000000003';
const instant = '2026-11-29T04:00:00Z';
const task: ProjectTaskRead = {
  assignmentId: null,
  createdAt: instant,
  description: null,
  dueOn: '2026-11-28',
  id: '30000000-0000-4000-8000-000000000001',
  overdue: true,
  priority: 'normal',
  projectId,
  revision: 1,
  status: 'pending',
  statusChangedAt: instant,
  title: 'Revisar inventario',
  updatedAt: instant,
};
const otherTask = {
  ...task,
  id: '30000000-0000-4000-8000-000000000002',
  title: 'Preparar materiales',
};
const assignment: ProjectVolunteerAssignment = {
  assignmentId,
  createdAt: instant,
  endedAt: null,
  projectId,
  startedAt: instant,
  updatedAt: instant,
  volunteerId: '40000000-0000-4000-8000-000000000001',
  volunteerName: 'Persona Uno',
};
const assignments = [
  assignment,
  {
    ...assignment,
    assignmentId: otherAssignmentId,
    volunteerName: 'Persona Dos',
  },
  { ...assignment, assignmentId: endedAssignmentId, endedAt: instant },
];

function taskPage(
  tasks: readonly ProjectTaskRead[],
  nextTaskId: string | null = null,
): Result<ProjectTaskPage> {
  return success({ nextTaskId, tasks });
}

function deferred<T>() {
  let resolveResult: ((result: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveResult = resolve;
  });
  return {
    promise,
    resolve(result: T) {
      if (!resolveResult) throw new Error('Missing test resolver');
      resolveResult(result);
    },
  };
}

function createGateway() {
  return {
    create: vi
      .fn<ProjectTaskGateway['create']>()
      .mockResolvedValue(success(task)),
    get: vi.fn<ProjectTaskGateway['get']>().mockResolvedValue(success(task)),
    list: vi
      .fn<ProjectTaskGateway['list']>()
      .mockResolvedValue(taskPage([task])),
    transition: vi
      .fn<ProjectTaskGateway['transition']>()
      .mockResolvedValue(success(task)),
    update: vi
      .fn<ProjectTaskGateway['update']>()
      .mockResolvedValue(success(task)),
  };
}

async function setup(gateway = createGateway()) {
  const service = new ProjectTaskService(gateway);
  const i18n = await createI18n();
  const onRefreshDetail = vi
    .fn<() => Promise<void>>()
    .mockResolvedValue(undefined);
  const node = (id = projectId, canManage = true) => (
    <I18nextProvider i18n={i18n}>
      <ProjectTasksSection
        assignments={id === projectId ? assignments : []}
        canManage={canManage}
        onRefreshDetail={onRefreshDetail}
        projectId={id}
        service={service}
      />
    </I18nextProvider>
  );
  return { ...render(node()), node, onRefreshDetail, user: userEvent.setup() };
}

const title = () => screen.getByRole('textbox', { name: 'Título de la tarea' });
const save = () => screen.getByRole('button', { name: 'Guardar tarea' });
const row = (name: string) =>
  within(screen.getByRole('row', { name: new RegExp(name, 'u') }));

afterEach(() => vi.restoreAllMocks());

describe('Project Tasks detail', () => {
  it('creates with defaults, prevents duplicate submission and offers only active occurrences', async () => {
    const gateway = createGateway();
    gateway.list.mockResolvedValueOnce(taskPage([]));
    const pending = deferred<Result<ProjectTask>>();
    gateway.create.mockReturnValue(pending.promise);
    const { user } = await setup(gateway);
    expect(
      await screen.findByText('No hay tareas para los filtros seleccionados.'),
    ).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Crear tarea' }));
    const priority = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Prioridad',
    });
    expect(priority).toHaveProperty('value', 'normal');
    expect(priority.labels?.[0]?.textContent).toBe('Prioridad');
    const select = screen.getByRole<HTMLSelectElement>('combobox', {
      name: /^Responsable$/u,
    });
    expect(select.labels?.[0]?.textContent).toBe('Responsable');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.getAttribute('value')),
    ).toEqual(['', assignmentId, otherAssignmentId]);
    expect(select).toHaveProperty('value', '');
    await user.type(title(), 'Revisar inventario');
    await user.selectOptions(select, assignmentId);
    const form = screen.getByRole('form', { name: 'Crear tarea' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(gateway.create).toHaveBeenCalledExactlyOnceWith(projectId, {
      assignmentId,
      description: null,
      dueOn: null,
      priority: 'normal',
      title: task.title,
    });
    await act(async () => {
      pending.resolve(success(task));
      await pending.promise;
    });
    expect(await screen.findByText('Tarea guardada.')).toBeDefined();
  });

  it('reassigns and unassigns with the current revision, then confirms a terminal transition', async () => {
    let current: ProjectTaskRead = { ...task, assignmentId };
    const gateway = createGateway();
    gateway.list.mockImplementation(() => Promise.resolve(taskPage([current])));
    gateway.update.mockImplementation((version, input) => {
      current = {
        ...current,
        ...input,
        assignmentId: input.assignmentId,
        revision: version.revision + 1,
      };
      return Promise.resolve(success(current));
    });
    gateway.transition.mockImplementation((version, status) => {
      current = {
        ...current,
        overdue: false,
        revision: version.revision + 1,
        status,
      };
      return Promise.resolve(success(current));
    });
    const confirmation = vi
      .spyOn(globalThis, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const { user } = await setup(gateway);
    await screen.findByText(task.title);
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: /^Responsable$/u }),
      otherAssignmentId,
    );
    await user.click(save());
    expect(
      await screen.findByRole('cell', { name: 'Persona Dos' }),
    ).toBeDefined();
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: /^Responsable$/u }),
      '',
    );
    await user.click(save());
    expect(
      await screen.findByRole('cell', { name: 'Sin responsable' }),
    ).toBeDefined();
    expect(gateway.update).toHaveBeenLastCalledWith(
      { projectId, revision: 2, taskId: task.id },
      expect.objectContaining({ assignmentId: null }),
    );
    await user.click(
      row(task.title).getByRole('button', { name: 'Completar tarea' }),
    );
    expect(gateway.transition).not.toHaveBeenCalled();
    await user.click(
      row(task.title).getByRole('button', { name: 'Completar tarea' }),
    );
    expect(confirmation).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByRole('cell', { name: 'Completada' }),
    ).toBeDefined();
    expect(row(task.title).getByText('Solo lectura')).toBeDefined();
    expect(row(task.title).queryByRole('button')).toBeNull();
    expect(screen.queryByText('Vencida', { exact: true })).toBeNull();
  });

  it('discards obsolete list responses and refreshes repeated filters from the first page', async () => {
    const gateway = createGateway();
    gateway.list.mockResolvedValueOnce(taskPage([task], task.id));
    const first = deferred<Result<ProjectTaskPage>>();
    const second = deferred<Result<ProjectTaskPage>>();
    const third = deferred<Result<ProjectTaskPage>>();
    gateway.list
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    const { user } = await setup(gateway);
    expect(await screen.findByText('Vencida', { exact: true })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(gateway.list).toHaveBeenLastCalledWith(projectId, {
      afterTaskId: task.id,
    });
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Filtrar tareas por estado' }),
      'pending',
    );
    expect(gateway.list).toHaveBeenLastCalledWith(projectId, {
      status: 'pending',
    });
    await user.click(screen.getByRole('button', { name: 'Actualizar tareas' }));
    expect(gateway.list).toHaveBeenLastCalledWith(projectId, {
      status: 'pending',
    });
    await act(async () => {
      third.resolve(
        taskPage([{ ...task, overdue: false, title: 'Resultado vigente' }]),
      );
      await third.promise;
    });
    await act(async () => {
      second.resolve(taskPage([otherTask]));
      await second.promise;
    });
    await act(async () => {
      first.resolve(taskPage([task]));
      await first.promise;
    });
    expect(screen.getByText('Resultado vigente')).toBeDefined();
    expect(screen.queryByText(otherTask.title)).toBeNull();
    expect(screen.queryByText('Vencida', { exact: true })).toBeNull();
  });

  it('loads the exact conflicting task outside the filter and keeps the previous draft separate', async () => {
    const gateway = createGateway();
    const latest = {
      ...task,
      revision: 4,
      status: 'in_progress',
      title: 'Cambio concurrente',
    } as const;
    gateway.list
      .mockResolvedValueOnce(taskPage([task]))
      .mockResolvedValueOnce(taskPage([task]))
      .mockResolvedValue(taskPage([]));
    gateway.update.mockResolvedValueOnce(
      failure({ code: 'task-stale', message: 'revision mismatch' }),
    );
    gateway.get.mockResolvedValueOnce(success(latest));
    const { user } = await setup(gateway);
    await screen.findByText(task.title);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Filtrar tareas por estado' }),
      'pending',
    );
    await screen.findByText(task.title);
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.clear(title());
    await user.type(title(), 'Mi borrador');
    await user.click(save());

    expect(
      await screen.findByText(
        'Versión vigente de Cambio concurrente (En curso)',
      ),
    ).toBeDefined();
    expect(gateway.get).toHaveBeenCalledExactlyOnceWith({
      projectId,
      taskId: task.id,
    });
    expect(gateway.update).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText('Borrador anterior'));
    expect(screen.getByText('Mi borrador')).toBeDefined();
    await user.click(
      screen.getByRole('button', { name: 'Revisar versión vigente' }),
    );
    expect(title()).toHaveProperty('value', latest.title);
    await user.click(
      screen.getByRole('button', { name: 'Usar borrador anterior' }),
    );
    expect(title()).toHaveProperty('value', 'Mi borrador');
    await user.click(save());
    expect(gateway.update).toHaveBeenLastCalledWith(
      { projectId, revision: latest.revision, taskId: task.id },
      expect.objectContaining({ title: 'Mi borrador' }),
    );
  });

  it('clears draft on task and project changes and ignores an old mutation', async () => {
    const gateway = createGateway();
    gateway.list.mockImplementation((id) =>
      Promise.resolve(
        id === projectId ? taskPage([task, otherTask]) : taskPage([]),
      ),
    );
    const pending = deferred<Result<ProjectTask>>();
    gateway.update.mockReturnValueOnce(pending.promise);
    const { node, rerender, user } = await setup(gateway);
    await screen.findByText(task.title);
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.clear(title());
    await user.type(title(), 'Borrador aislado');
    await user.click(
      row(otherTask.title).getByRole('button', { name: 'Editar tarea' }),
    );
    expect(title()).toHaveProperty('value', otherTask.title);
    await user.click(save());
    rerender(node(otherProjectId));
    await screen.findByText('No hay tareas para los filtros seleccionados.');
    await user.click(screen.getByRole('button', { name: 'Crear tarea' }));
    await user.type(title(), 'Borrador de otro proyecto');
    await act(async () => {
      pending.resolve(success(otherTask));
      await pending.promise;
    });
    expect(title()).toHaveProperty('value', 'Borrador de otro proyecto');
    expect(screen.queryByText('Tarea guardada.')).toBeNull();
  });

  it('keeps a draft read only after refresh confirms a concurrent terminal transition', async () => {
    const gateway = createGateway();
    gateway.list
      .mockResolvedValueOnce(taskPage([task]))
      .mockResolvedValueOnce(
        taskPage([
          { ...task, overdue: false, revision: 2, status: 'completed' },
        ]),
      )
      .mockResolvedValue(taskPage([]));
    const { user } = await setup(gateway);
    await screen.findByText(task.title);
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.clear(title());
    await user.type(title(), 'Borrador original');
    await user.click(screen.getByRole('button', { name: 'Actualizar tareas' }));
    await screen.findByText(/El borrador queda en solo lectura/u);
    expect(title()).toHaveProperty('value', 'Borrador original');
    expect(save()).toHaveProperty('disabled', true);

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Filtrar tareas por estado' }),
      'pending',
    );
    await screen.findByText('No hay tareas para los filtros seleccionados.');
    expect(save()).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('form', { name: 'Editar tarea' }));
    expect(gateway.update).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('renders history without actions when closed or read only, including ended assignment labels', async () => {
    const gateway = createGateway();
    gateway.list.mockResolvedValue(
      taskPage([
        {
          ...task,
          assignmentId: endedAssignmentId,
          overdue: false,
          status: 'completed',
        },
      ]),
    );
    const { node, rerender } = await setup(gateway);
    rerender(node(projectId, false));
    expect(await screen.findByText('Solo lectura')).toBeDefined();
    expect(
      screen.getByRole('cell', { name: /Persona Uno \(histórica/u }),
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Crear tarea' })).toBeNull();
    expect(row(task.title).queryByRole('button')).toBeNull();
  });

  it('clears drafts and rows when a manager loses scope during editing', async () => {
    const gateway = createGateway();
    const denied = failure({ code: 'forbidden', message: 'permission_denied' });
    gateway.list
      .mockResolvedValueOnce(taskPage([task]))
      .mockResolvedValue(denied);
    gateway.update.mockResolvedValue(denied);
    const { onRefreshDetail, user } = await setup(gateway);
    await screen.findByText(task.title);
    await user.click(
      row(task.title).getByRole('button', { name: 'Editar tarea' }),
    );
    await user.click(save());
    await waitFor(() => {
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    });
    expect(screen.getByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('No tienes permiso'),
    );
    expect(screen.queryByText(task.title)).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Crear tarea' })).toBeNull();
    expect(onRefreshDetail).toHaveBeenCalled();
  });

  it('rereads the unfiltered list before allowing another create after an uncertain response', async () => {
    const gateway = createGateway();
    const refreshed = deferred<Result<ProjectTaskPage>>();
    gateway.list
      .mockResolvedValueOnce(taskPage([]))
      .mockReturnValueOnce(refreshed.promise);
    gateway.create.mockRejectedValueOnce(new Error('connection closed'));
    const { user } = await setup(gateway);
    await user.click(
      await screen.findByRole('button', { name: 'Crear tarea' }),
    );
    await user.type(title(), task.title);
    await user.click(save());
    expect(await screen.findByText(/No se pudo confirmar/u)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Crear tarea' })).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    await act(async () => {
      refreshed.resolve(taskPage([task]));
      await refreshed.promise;
    });
    expect(screen.getByText(task.title)).toBeDefined();
    expect(gateway.create).toHaveBeenCalledTimes(1);
  });
});
