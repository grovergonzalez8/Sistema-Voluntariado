import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  failure,
  success,
  type Result,
} from '@sistema-voluntariado/shared-kernel';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

import { createI18n } from '../../../app/providers/i18n';
import type {
  GroupManagementGateway,
  GroupQuery,
} from '../application/group-management-gateway';
import { GroupManagementService } from '../application/group-management-service';
import type { VolunteerGroup } from '../domain/volunteer-group';
import { GroupDetailPage } from './group-detail-page';
import { GroupCreatePage, GroupsPage } from './groups-pages';

const groupId = '50000000-0000-4000-8000-000000000001';
const otherId = '50000000-0000-4000-8000-000000000002';
const instant = '2026-12-01T04:00:00Z';
const group: VolunteerGroup = {
  id: groupId,
  name: 'Grupo A',
  description: null,
  revision: 1,
  status: 'active',
  archivedAt: null,
  createdAt: instant,
  updatedAt: instant,
};

function deferred<T>() {
  let resolve = (_value: T): void => {
    throw new Error('Missing test resolver');
  };
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function fixture() {
  const unsupported = () =>
    Promise.resolve(
      failure({ code: 'unexpected', message: 'Unsupported fixture' }),
    );
  const gateway = {
    get: vi
      .fn<GroupManagementGateway['get']>()
      .mockResolvedValue(success(group)),
    list: vi
      .fn<GroupManagementGateway['list']>()
      .mockResolvedValue(success({ items: [group], nextId: null })),
    listMemberships: vi
      .fn<GroupManagementGateway['listMemberships']>()
      .mockResolvedValue(success({ items: [], nextId: null })),
    create: vi
      .fn<GroupManagementGateway['create']>()
      .mockImplementation(unsupported),
    update: vi
      .fn<GroupManagementGateway['update']>()
      .mockImplementation(unsupported),
    archive: vi
      .fn<GroupManagementGateway['archive']>()
      .mockImplementation(unsupported),
    addMember: vi
      .fn<GroupManagementGateway['addMember']>()
      .mockImplementation(unsupported),
    endMembership: vi
      .fn<GroupManagementGateway['endMembership']>()
      .mockImplementation(unsupported),
    searchCandidates: vi
      .fn<GroupManagementGateway['searchCandidates']>()
      .mockImplementation(unsupported),
  };
  return {
    gateway,
    props: {
      scope: 'actor:1',
      service: new GroupManagementService(gateway),
      canManage: true,
      canReadVolunteerRegistry: true,
      onForbidden: vi.fn(),
    },
  };
}

async function renderGroups(element: ReactNode) {
  const i18n = await createI18n();
  const client = new QueryClient();
  const wrap = (children: ReactNode) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(wrap(element));
  return {
    user: userEvent.setup(),
    route: (next: ReactNode) => {
      view.rerender(wrap(next));
    },
  };
}

it('searches the same value again, resets the cursor on filters and ignores superseded results', async () => {
  const { gateway, props } = fixture();
  const older =
    deferred<
      Result<{ items: readonly VolunteerGroup[]; nextId: string | null }>
    >();
  const queries: GroupQuery[] = [];
  gateway.list.mockImplementation((query) => {
    queries.push(query);
    if (queries.length === 2) return older.promise;
    const item =
      query.status === 'archived'
        ? {
            ...group,
            id: otherId,
            name: 'Archivado vigente',
            status: 'archived' as const,
            archivedAt: instant,
          }
        : group;
    return Promise.resolve(
      success({
        items: [item],
        nextId: query.status || query.afterId ? null : groupId,
      }),
    );
  });
  const { user } = await renderGroups(<GroupsPage {...props} />);
  await screen.findByRole('link', { name: group.name });
  await user.click(screen.getByRole('button', { name: 'Siguiente' }));
  await waitFor(() => {
    expect(queries[1]?.afterId).toBe(groupId);
  });
  await user.type(screen.getByLabelText('Buscar por nombre'), 'Grupo');
  await user.click(screen.getByRole('button', { name: 'Buscar' }));
  await screen.findByRole('link', { name: group.name });
  await user.click(screen.getByRole('button', { name: 'Buscar' }));
  await waitFor(() => {
    expect(queries.filter((query) => query.search === 'Grupo')).toHaveLength(2);
  });
  await user.selectOptions(
    screen.getByLabelText('Estado', { exact: true }),
    'archived',
  );
  await screen.findByRole('link', { name: 'Archivado vigente' });
  await act(async () => {
    older.resolve(
      success({
        items: [{ ...group, name: 'Resultado obsoleto' }],
        nextId: null,
      }),
    );
    await older.promise;
  });
  expect(queries.at(-1)).toMatchObject({
    status: 'archived',
    afterId: undefined,
  });
  expect(screen.queryByText('Resultado obsoleto')).toBeNull();
});

it('preserves the draft through a conflict and requires explicit adoption of the current revision', async () => {
  const { gateway, props } = fixture();
  gateway.get
    .mockResolvedValueOnce(
      success({ ...group, description: 'Descripción vigente' }),
    )
    .mockResolvedValue(
      success({ ...group, revision: 2, name: 'Cambio vigente' }),
    );
  gateway.update
    .mockResolvedValueOnce(
      failure({ code: 'group-stale', message: 'Group stale' }),
    )
    .mockResolvedValueOnce(
      success({ ...group, name: 'Mi borrador', revision: 3 }),
    );
  const { user } = await renderGroups(
    <GroupDetailPage {...props} groupId={groupId} />,
  );
  await user.click(await screen.findByRole('button', { name: 'Editar grupo' }));
  const description = screen.getByLabelText<HTMLTextAreaElement>('Descripción');
  expect(description.value).toBe('Descripción vigente');
  expect(Array.from(description.labels, (label) => label.textContent)).toEqual([
    'Descripción',
  ]);
  const name = screen.getByLabelText<HTMLInputElement>('Nombre', {
    exact: true,
  });
  await user.clear(name);
  await user.type(name, 'Mi borrador');
  const save = screen.getByRole('button', { name: 'Guardar grupo' });
  await user.click(save);
  await screen.findByRole('heading', { name: 'Cambio vigente' });
  expect(name.value).toBe('Mi borrador');
  expect(save.hasAttribute('disabled')).toBe(true);
  await waitFor(() => {
    expect(
      screen
        .getByRole('button', { name: 'Usar revisión vigente' })
        .hasAttribute('disabled'),
    ).toBe(false);
  });
  await user.click(
    screen.getByRole('button', { name: 'Usar revisión vigente' }),
  );
  await user.click(save);
  await screen.findByRole('heading', { name: 'Mi borrador' });
  expect(gateway.update.mock.calls.map(([version]) => version)).toEqual([
    { groupId, revision: 1 },
    { groupId, revision: 2 },
  ]);
});

it('blocks duplicate submissions and ignores late writes after a route or authority remount', async () => {
  const { gateway, props } = fixture();
  gateway.get.mockImplementation((id) =>
    Promise.resolve(
      success(
        id === groupId ? group : { ...group, id: otherId, name: 'Grupo B' },
      ),
    ),
  );
  const write = deferred<Result<VolunteerGroup>>();
  gateway.update.mockReturnValue(write.promise);
  const { user, route } = await renderGroups(
    <GroupDetailPage key="initial" {...props} groupId={groupId} />,
  );
  await user.click(await screen.findByRole('button', { name: 'Editar grupo' }));
  const form = screen.getByRole('form', { name: 'Editar grupo' });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(gateway.update).toHaveBeenCalledOnce();
  route(
    <GroupDetailPage
      key="replacement"
      {...props}
      scope="other-actor:2"
      groupId={otherId}
      canManage={false}
    />,
  );
  await screen.findByRole('heading', { name: 'Grupo B' });
  await act(async () => {
    write.resolve(
      success({ ...group, name: 'Respuesta obsoleta', revision: 2 }),
    );
    await write.promise;
  });
  expect(screen.queryByText('Respuesta obsoleta')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Editar grupo' })).toBeNull();
});

it('retains an uncertain creation draft and prevents sending it a second time', async () => {
  const { gateway, props } = fixture();
  gateway.create.mockResolvedValueOnce(
    failure({ code: 'mutation-uncertain', message: 'Unknown' }),
  );
  const { user } = await renderGroups(<GroupCreatePage {...props} />);
  await user.type(screen.getByLabelText('Nombre', { exact: true }), 'Mi grupo');
  const save = screen.getByRole('button', { name: 'Guardar grupo' });
  await user.click(save);
  await screen.findByRole('alert');
  expect(save.hasAttribute('disabled')).toBe(true);
  expect(
    screen.getByLabelText<HTMLInputElement>('Nombre', { exact: true }).value,
  ).toBe('Mi grupo');
  expect(
    screen
      .getByRole('link', { name: 'Consultar grupos en otra pestaña' })
      .getAttribute('target'),
  ).toBe('_blank');
  await user.click(save);
  expect(gateway.create).toHaveBeenCalledOnce();
});

it('rereads an uncertain archive without replaying it', async () => {
  const { gateway, props } = fixture();
  gateway.get.mockResolvedValueOnce(success(group)).mockResolvedValue(
    success({
      ...group,
      status: 'archived',
      archivedAt: instant,
      revision: 2,
    }),
  );
  gateway.archive.mockResolvedValueOnce(
    failure({ code: 'mutation-uncertain', message: 'Unknown' }),
  );
  const { user } = await renderGroups(
    <GroupDetailPage {...props} groupId={groupId} />,
  );
  await user.click(
    await screen.findByRole('button', { name: 'Archivar grupo' }),
  );
  await user.click(screen.getByRole('button', { name: 'Confirmar archivo' }));
  await screen.findByText('Archivado', { exact: true });
  expect(gateway.archive).toHaveBeenCalledOnce();
  expect(gateway.listMemberships).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('button', { name: 'Editar grupo' })).toBeNull();
});

it('reconciles the detail when candidate lookup finds a concurrent archive', async () => {
  const { gateway, props } = fixture();
  gateway.get.mockResolvedValueOnce(success(group)).mockResolvedValue(
    success({
      ...group,
      status: 'archived',
      archivedAt: instant,
      revision: 2,
    }),
  );
  gateway.searchCandidates.mockResolvedValueOnce(
    failure({ code: 'group-archived', message: 'Archived' }),
  );
  const { user } = await renderGroups(
    <GroupDetailPage {...props} groupId={groupId} />,
  );
  await user.type(
    await screen.findByLabelText('Buscar voluntario por nombre'),
    'Fixture',
  );
  await user.click(screen.getByRole('button', { name: 'Buscar' }));
  await screen.findByText('Archivado', { exact: true });
  expect(screen.queryByRole('button', { name: 'Archivar grupo' })).toBeNull();
  expect(screen.queryByLabelText('Buscar voluntario por nombre')).toBeNull();
});
