import { expect, test, type Page } from "@playwright/test";

// The header units setting: SI / Imperial / Custom presets and the per-quantity "Customise" dialog.

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto("./#/structural?tab=beam");
  await expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
});

test.afterAll(async () => page.close());

async function setRows(rows: Record<string, string>) {
  await page.getByTestId("units-customise").click();
  const dialog = page.getByTestId("units-dialog");
  await expect(dialog).toBeVisible();
  for (const [key, unit] of Object.entries(rows)) await dialog.getByTestId(`unit-row-${key}`).selectOption(unit);
  await page.keyboard.press("Escape"); // the dialog closes from the keyboard
  await expect(dialog).toBeHidden();
}

test("SI preset shows mm and MPa on the beam results", async () => {
  await expect(page.getByTestId("units-SI")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("calculate").click();
  await expect(page.getByTestId("result-max_bending_stress")).toContainText("MPa");
  await expect(page.getByTestId("result-max_deflection")).toContainText("mm");
  await expect(page.locator('[data-testid="chart-deflection"] .ytitle')).toContainText("[mm]");
});

test("custom stress = GPa and length = cm reach the structural results and charts", async () => {
  await setRows({ Pa: "GPa", m: "cm" });
  await expect(page.getByTestId("units-Custom")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("result-max_bending_stress")).toContainText("GPa");
  await expect(page.getByTestId("result-max_deflection")).toContainText("cm");
  await expect(page.locator('[data-testid="chart-deflection"] .ytitle')).toContainText("[cm]");
  await expect(page.locator('[data-testid="chart-deflection"] .xtitle')).toContainText("[cm]");
});

test("a thermo tool input follows the custom length unit, also after a reload", async () => {
  await page.goto("./#/tool/thermo.pipe_pressure_drop");
  const length = page.getByLabel(/Pipe length/);
  await expect(page.locator("label", { hasText: "Pipe length" })).toContainText("[cm]");
  await expect(length).toHaveValue("10000"); // 100 m
  await page.reload();
  await expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
  await expect(page.getByTestId("units-Custom")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("label", { hasText: "Pipe length" })).toContainText("[cm]");
});

test("Reset to SI restores mm and MPa", async () => {
  await page.getByTestId("units-customise").click();
  await page.getByTestId("units-reset-SI").click();
  await page.getByTestId("units-close").click();
  await expect(page.getByTestId("units-SI")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("label", { hasText: "Pipe length" })).toContainText("[mm]");
  await expect(page.getByLabel(/Pipe length/)).toHaveValue("100000");
  await expect(page.getByRole("main").locator("label", { hasText: "Pressure (absolute)" })).toContainText("[MPa]");
});
