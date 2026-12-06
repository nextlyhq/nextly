// Scratch prepare for visual-check: opens the Languages menu.
export default async page => {
  const button = page.getByRole("button", { name: /^Languages/ });
  if (!(await button.isVisible().catch(() => false))) return;
  await button.click();
  await page.getByRole("menu").waitFor();
};
