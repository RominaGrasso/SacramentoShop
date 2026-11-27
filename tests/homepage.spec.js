
const { test, expect } = require('./fixtures');

test('La página principal carga correctamente', async ({ page }) => {
  await page.goto('/');

  // Verificar que el título sea correcto
  await expect(page).toHaveTitle(/Sacramento Adventures/i);

  // Verificar que la página tenga contenido visible
  await expect(page.locator('body')).toBeVisible();

  // Verificar que exista al menos un enlace
  const links = page.locator('a');
  expect(await links.count()).toBeGreaterThan(0);
});

