import { expect, test, type Page } from '@playwright/test';

const adminEmail = 'administrator@example.invalid';
const managerEmail = 'project-manager@example.invalid';
const localPassword = 'local-test-only-not-a-secret';

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña').fill(localPassword);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page).toHaveURL(/\/app\/profile$/u);
}

async function createProject(page: Page, name: string): Promise<string> {
  await page.getByRole('link', { exact: true, name: 'Proyectos' }).click();
  await page.getByRole('link', { name: 'Crear proyecto' }).click();
  await page.locator('input[name="projectName"]').fill(name);
  await page.getByRole('button', { name: 'Guardar proyecto' }).click();
  await expect(page).toHaveURL(/\/app\/admin\/projects\/[0-9a-f-]+$/u);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return page.url();
}

const tasks = (page: Page) =>
  page.getByRole('region', { name: 'Tareas', exact: true }).filter({
    has: page.getByRole('heading', { name: 'Tareas', exact: true }),
  });
const taskRow = (page: Page, title: string) =>
  tasks(page).getByRole('row').filter({ hasText: title });

async function createTask(page: Page, title: string): Promise<void> {
  await tasks(page).getByRole('button', { name: 'Crear tarea' }).click();
  await tasks(page).getByLabel('Título de la tarea').fill(title);
  await expect(
    tasks(page).getByLabel('Prioridad', { exact: true }),
  ).toHaveValue('normal');
  await expect(
    tasks(page).getByLabel('Responsable', { exact: true }),
  ).toHaveValue('');
  await tasks(page).getByRole('button', { name: 'Guardar tarea' }).click();
  await expect(taskRow(page, title)).toBeVisible();
  await expect(
    taskRow(page, title).getByText('Pendiente', { exact: true }),
  ).toBeVisible();
}

test('Project Tasks persist across edits, guards, completion, and project closure', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const suffix = String(Date.now());
  const volunteer = `Voluntario sintético Tasks ${suffix}`;
  const title = 'Revisar inventario';
  const edited = 'Revisar inventario actualizado';
  await signIn(page, adminEmail);

  await page.getByRole('link', { exact: true, name: 'Voluntarios' }).click();
  await page
    .getByRole('link', { name: 'Registrar voluntario' })
    .first()
    .click();
  await page.getByLabel('Nombre completo').fill(volunteer);
  await page.getByRole('button', { name: 'Guardar voluntario' }).click();
  await expect(page).toHaveURL(/\/app\/admin\/volunteers\/[0-9a-f-]+$/u);

  await createProject(page, `Proyecto sintético Tasks ${suffix}`);
  await createTask(page, title);

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Cerrar proyecto' }).click();
  await expect(
    page.getByText(
      'Completa o cancela todas las tareas abiertas antes de cerrar el proyecto.',
    ),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Ver tareas pendientes' }).click();
  await expect(tasks(page).getByLabel('Filtrar tareas por estado')).toHaveValue(
    'pending',
  );

  const search = page.getByLabel('Buscar voluntario por nombre');
  await search.fill(volunteer);
  await search
    .locator('xpath=ancestor::form')
    .getByRole('button', { name: 'Buscar' })
    .click();
  await page.getByRole('button', { exact: true, name: 'Asignar' }).click();
  await expect(page.getByRole('cell', { name: volunteer })).toBeVisible();

  await taskRow(page, title)
    .getByRole('button', { name: 'Editar tarea' })
    .click();
  await tasks(page).getByLabel('Título de la tarea').fill(edited);
  await tasks(page)
    .getByLabel('Fecha límite', { exact: true })
    .fill('2020-01-02');
  await tasks(page)
    .getByLabel('Prioridad', { exact: true })
    .selectOption('high');
  await tasks(page)
    .getByLabel('Responsable', { exact: true })
    .selectOption({ label: volunteer });
  await tasks(page).getByRole('button', { name: 'Guardar tarea' }).click();
  await expect(
    taskRow(page, edited).getByText('Vencida', { exact: true }),
  ).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Finalizar asignación' }).click();
  await expect(
    page.getByText(
      'Completa, cancela, reasigna o desasigna las tareas abiertas de esta asignación antes de finalizarla.',
    ),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Ver tareas pendientes' }).click();
  const assigneeFilter = tasks(page).getByLabel(
    'Filtrar tareas por responsable',
  );
  await expect(assigneeFilter.locator('option:checked')).toHaveText(volunteer);
  await tasks(page)
    .getByLabel('Filtrar tareas por prioridad')
    .selectOption('low');
  await expect(
    tasks(page).getByText('No hay tareas para los filtros seleccionados.'),
  ).toBeVisible();
  await tasks(page)
    .getByLabel('Filtrar tareas por prioridad')
    .selectOption('high');
  await taskRow(page, edited)
    .getByRole('button', { name: 'Iniciar tarea' })
    .click();
  await expect(
    tasks(page).getByText('No hay tareas para los filtros seleccionados.'),
  ).toBeVisible();
  await tasks(page)
    .getByLabel('Filtrar tareas por estado')
    .selectOption('in_progress');
  await expect(
    taskRow(page, edited).getByText('En curso', { exact: true }),
  ).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await taskRow(page, edited)
    .getByRole('button', { name: 'Completar tarea' })
    .click();
  await expect(
    tasks(page).getByText('No hay tareas para los filtros seleccionados.'),
  ).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Finalizar asignación' }).click();
  await expect(page.getByText('Asignación finalizada.')).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Cerrar proyecto' }).click();
  await expect(page.getByText('Proyecto cerrado.')).toBeVisible();

  await expect(
    taskRow(page, edited).getByText('Completada', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    taskRow(page, edited).getByText('Completada', { exact: true }),
  ).toBeVisible();
  await expect(
    taskRow(page, edited).getByText(volunteer + ' (histórica', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    taskRow(page, edited).getByText('Solo lectura', { exact: true }),
  ).toBeVisible();
  await expect(
    taskRow(page, edited).getByText('Vencida', { exact: true }),
  ).toHaveCount(0);
  await expect(
    tasks(page).getByRole('button', { name: 'Crear tarea' }),
  ).toHaveCount(0);
  await expect(
    tasks(page).getByRole('button', { name: 'Editar tarea' }),
  ).toHaveCount(0);
});

test('scoped manager resolves a concurrent edit and loses access when scope ends', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const suffix = String(Date.now());
  const title = 'Preparar materiales';
  await signIn(page, adminEmail);
  const foreignUrl = await createProject(
    page,
    `Proyecto sintético ajeno ${suffix}`,
  );
  const projectUrl = await createProject(
    page,
    `Proyecto sintético con scope ${suffix}`,
  );
  await createTask(page, title);
  const search = page.getByLabel('Buscar responsable de proyecto por nombre');
  await search.fill('Project Manager Fixture');
  await search
    .locator('xpath=ancestor::form')
    .getByRole('button', { name: 'Buscar' })
    .click();
  await page.getByRole('button', { name: 'Asignar responsable' }).click();
  await expect(
    page.getByText('Responsable de proyecto asignado.'),
  ).toBeVisible();

  const context = await browser.newContext({
    baseURL: new URL(projectUrl).origin,
  });
  try {
    const manager = await context.newPage();
    await signIn(manager, managerEmail);
    await manager.goto(foreignUrl);
    await expect(
      manager.getByText(
        'No tienes permiso para realizar esta operación de proyectos.',
      ),
    ).toBeVisible();
    await manager.goto(projectUrl);
    await expect(taskRow(manager, title)).toBeVisible();
    await expect(
      manager.getByRole('button', { name: 'Cerrar proyecto' }),
    ).toHaveCount(0);

    await taskRow(manager, title)
      .getByRole('button', { name: 'Editar tarea' })
      .click();
    await tasks(manager)
      .getByLabel('Título de la tarea')
      .fill('Borrador del manager');
    await taskRow(page, title)
      .getByRole('button', { name: 'Editar tarea' })
      .click();
    await tasks(page)
      .getByLabel('Título de la tarea')
      .fill('Cambio del administrator');
    await tasks(page).getByRole('button', { name: 'Guardar tarea' }).click();
    await expect(taskRow(page, 'Cambio del administrator')).toBeVisible();
    await tasks(manager).getByRole('button', { name: 'Guardar tarea' }).click();
    await expect(
      tasks(manager).getByText(/Otra persona cambió esta tarea/u),
    ).toBeVisible();
    await tasks(manager)
      .getByRole('button', { name: 'Revisar versión vigente' })
      .click();
    await expect(tasks(manager).getByLabel('Título de la tarea')).toHaveValue(
      'Cambio del administrator',
    );
    await tasks(manager)
      .getByRole('button', { name: 'Usar borrador anterior' })
      .click();
    await tasks(manager).getByRole('button', { name: 'Guardar tarea' }).click();
    await expect(taskRow(manager, 'Borrador del manager')).toBeVisible();

    await taskRow(manager, 'Borrador del manager')
      .getByRole('button', { name: 'Editar tarea' })
      .click();
    await tasks(manager)
      .getByLabel('Título de la tarea')
      .fill('Cambio fuera de alcance');
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Finalizar responsable' }).click();
    await expect(
      page.getByText('Asignación del responsable finalizada.'),
    ).toBeVisible();
    await tasks(manager).getByRole('button', { name: 'Guardar tarea' }).click();
    await expect(
      manager.getByText(
        'No tienes permiso para realizar esta operación de proyectos.',
      ),
    ).toBeVisible();
    await expect(tasks(manager)).toHaveCount(0);
    await page.reload();
    await expect(taskRow(page, 'Borrador del manager')).toBeVisible();
    await expect(taskRow(page, 'Cambio fuera de alcance')).toHaveCount(0);

    await manager.getByRole('button', { name: 'Cerrar sesión' }).click();
    await signIn(manager, 'volunteer-a@example.invalid');
    await manager.goto(projectUrl);
    await expect(
      manager.getByRole('heading', {
        name: /^(Acceso denegado|Access denied)$/u,
      }),
    ).toBeVisible();
    await expect(tasks(manager)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
