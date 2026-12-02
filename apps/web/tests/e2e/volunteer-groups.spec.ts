import { expect, test, type Page } from '@playwright/test';

const adminEmail = 'administrator@example.invalid';
const managerEmail = 'project-manager@example.invalid';
const localPassword = 'local-test-only-not-a-secret';
const groups = '/app/admin/groups';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña').fill(localPassword);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page).toHaveURL(/\/app\/profile$/u);
}

async function createGroup(page: Page, name: string, description: string) {
  await page.getByRole('link', { name: 'Grupos', exact: true }).click();
  await page.getByRole('link', { name: 'Crear grupo', exact: true }).click();
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Descripción', { exact: true }).fill(description);
  await page.getByRole('button', { name: 'Guardar grupo' }).click();
  await expect(page).toHaveURL(/\/app\/admin\/groups\/[0-9a-f-]+$/u);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  return page.url();
}

async function addMember(page: Page, volunteer: string, volunteerId: string) {
  const search = page.getByLabel('Buscar voluntario por nombre', {
    exact: true,
  });
  await search.fill(volunteer);
  await search.press('Enter');
  const select = page.getByRole('combobox', {
    name: 'Voluntario',
    exact: true,
  });
  await expect(
    select.locator('option').filter({ hasText: volunteer }),
  ).toBeAttached();
  await select.selectOption(volunteerId);
  await page.getByRole('button', { name: 'Incorporar', exact: true }).click();
  await expect(
    page.getByRole('row').filter({ hasText: volunteer }),
  ).toHaveCount(1);
}

async function endMembership(page: Page, volunteer: string) {
  await page
    .getByRole('row')
    .filter({ hasText: volunteer })
    .getByRole('button', { name: 'Finalizar membresía' })
    .click();
  await page.getByRole('button', { name: 'Confirmar finalización' }).click();
  await expect(page.getByText('No hay integrantes activos')).toBeVisible();
}

async function archive(page: Page) {
  await page
    .getByRole('button', { name: 'Archivar grupo', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Confirmar archivo', exact: true })
    .click();
}

test('Groups keeps homonyms, simultaneous memberships and history independent and enforces terminal archive', async ({
  page,
  browser,
}) => {
  test.setTimeout(105_000);
  const suffix = String(Date.now());
  const volunteer = 'Voluntario sintético Groups ' + suffix;
  const name = 'Grupo sintético ' + suffix;
  await signIn(page, adminEmail);
  await page.getByRole('link', { name: 'Voluntarios', exact: true }).click();
  await page
    .getByRole('link', { name: 'Registrar voluntario' })
    .first()
    .click();
  await page.getByLabel('Nombre completo').fill(volunteer);
  await page.getByRole('button', { name: 'Guardar voluntario' }).click();
  await expect(page).toHaveURL(/\/app\/admin\/volunteers\/[0-9a-f-]+$/u);
  const volunteerId = new URL(page.url()).pathname.split('/').at(-1);
  if (!volunteerId) throw new Error('Missing volunteer test fixture');

  const firstUrl = await createGroup(page, name, 'Primera ficha');
  const secondUrl = await createGroup(page, name, 'Segunda ficha');
  expect(firstUrl).not.toBe(secondUrl);
  await page.getByRole('link', { name: 'Grupos', exact: true }).click();
  const search = page.getByLabel('Buscar por nombre', { exact: true });
  await search.fill(name);
  await search.press('Enter');
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(2);
  await search.press('Enter');
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(2);
  await expect(
    page.getByRole('link', { name, exact: true }).first(),
  ).toHaveAccessibleDescription(/^[0-9a-f-]{36}$/u);

  await page.goto(firstUrl);
  await addMember(page, volunteer, volunteerId);
  await page.goto(secondUrl);
  await addMember(page, volunteer, volunteerId);
  await page.goto(firstUrl);
  await archive(page);
  await expect(page.getByRole('alert')).toHaveText(
    'Finaliza todas las membresías activas antes de archivar el grupo.',
  );
  await page.getByRole('button', { name: 'Ver integrantes activos' }).click();
  await endMembership(page, volunteer);
  await addMember(page, volunteer, volunteerId);
  await endMembership(page, volunteer);
  await archive(page);
  await expect(page.getByText('Archivado', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Historial de membresías' }).click();
  await expect(
    page.getByRole('row').filter({ hasText: volunteer }),
  ).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Editar grupo' })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole('button', { name: 'Archivar grupo' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Incorporar integrante' }),
  ).toHaveCount(0);

  await page.goto(secondUrl);
  await expect(
    page.getByRole('row').filter({ hasText: volunteer }),
  ).toHaveCount(1);
  await page.getByRole('link', { name: 'Grupos', exact: true }).click();
  await page.getByLabel('Buscar por nombre').fill(name);
  await page.getByLabel('Buscar por nombre').press('Enter');
  await page
    .getByRole('combobox', { name: 'Estado', exact: true })
    .selectOption('archived');
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(1);
  await expect(page.getByRole('link', { name, exact: true })).toHaveAttribute(
    'href',
    new URL(firstUrl).pathname,
  );

  const other = await browser.newContext({ baseURL: new URL(firstUrl).origin });
  try {
    const manager = await other.newPage();
    await signIn(manager, managerEmail);
    await expect(
      manager.getByRole('link', { name: 'Grupos', exact: true }),
    ).toHaveCount(0);
    await manager.getByRole('link', { name: 'Proyectos', exact: true }).click();
    await expect(manager).toHaveURL(/\/app\/admin\/projects$/u);
    await manager.goto(firstUrl);
    await expect(
      manager.getByRole('heading', { name: 'Acceso denegado' }),
    ).toBeVisible();
    await expect(
      manager.getByRole('heading', { name, exact: true }),
    ).toHaveCount(0);
    await manager.goto(groups + '/new');
    await expect(
      manager.getByRole('heading', { name: 'Acceso denegado' }),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test('a concurrent edit keeps the draft and rechecks the live revision before using it', async ({
  page,
  context,
}) => {
  const name = 'Grupo sintético revisión ' + String(Date.now());
  await signIn(page, adminEmail);
  const url = await createGroup(page, name, 'Antes del cambio');
  const parallel = await context.newPage();
  try {
    await parallel.goto(url);
    await page
      .getByRole('button', { name: 'Editar grupo', exact: true })
      .click();
    await page
      .getByLabel('Descripción', { exact: true })
      .fill('Borrador recuperable');
    await parallel
      .getByRole('button', { name: 'Editar grupo', exact: true })
      .click();
    await parallel
      .getByLabel('Descripción', { exact: true })
      .fill('Primera edición guardada');
    await parallel.getByRole('button', { name: 'Guardar grupo' }).click();
    await expect(
      parallel.getByText('Primera edición guardada', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Guardar grupo' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'Otra operación cambió el grupo',
    );
    await expect(
      page.getByText('Primera edición guardada', { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue(
      'Borrador recuperable',
    );
    await expect(
      page.getByRole('button', { name: 'Guardar grupo' }),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Usar revisión vigente' }).click();
    await page.getByRole('button', { name: 'Guardar grupo' }).click();
    await expect(
      page.getByText('Borrador recuperable', { exact: true }),
    ).toBeVisible();
  } finally {
    await parallel.close();
  }
});
