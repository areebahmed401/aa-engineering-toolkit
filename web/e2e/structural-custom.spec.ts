import { expect, test, type Page } from "@playwright/test";

// Drawn polygon section and the "Custom…" material of the structural page.

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto("./#/structural?tab=section");
  await expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
});

test.afterAll(async () => page.close());

test("drawn polygon: adding a point to the outline updates the area", async () => {
  await page.getByTestId("shape-custom").click();
  await expect(page.getByTestId("polygon-editor")).toBeVisible();
  await expect(page.getByTestId("dimension-fields").getByTestId("field-width")).toHaveCount(0);

  // default 100 x 100 x 10 mm angle: A = 19 cm²
  await expect(page.getByTestId("result-area")).toContainText("19");
  await expect(page.getByTestId("poly-node-0-5")).toHaveCount(1);

  // a seventh point 20 mm to the left of the outline's left edge adds a triangle of 0.5 * 100 mm * 20 mm = 10 cm²
  await page.getByTestId("poly-add-point").click();
  await expect(page.getByTestId("poly-node-0-6")).toHaveCount(1);
  await page.getByTestId("poly-point-6-z").fill("-20");
  await page.getByTestId("poly-point-6-y").fill("50");
  await expect(page.getByTestId("result-area")).toContainText("29");
  // the properties Python cannot give for a polygon are shown as n/a
  await expect(page.getByTestId("result-J_torsion")).toContainText("n/a");
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // a loop under three points is flagged in the editor and not sent
  await page.getByTestId("poly-add-hole").click();
  await expect(page.getByTestId("poly-warning")).toContainText("Hole 1 needs at least 3 points");
  await page.getByTestId("poly-delete-hole").click();
  await expect(page.getByTestId("poly-warning")).toHaveCount(0);
});

test("drawn polygon: torsion asks for the drawn thin-walled source", async () => {
  await page.getByTestId("tab-torsion").click();
  await expect(page.getByTestId("torsion-error")).toContainText("Drawn section (tab 5)");
});

test("custom material: changing the density changes the mass per metre", async () => {
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("shape-custom").click();
  await page.getByTestId("field-material").selectOption("Custom");
  await expect(page.getByTestId("field-custom-rho")).toBeVisible();

  await page.getByTestId("field-custom-rho").fill("7850");
  await expect(page.getByTestId("result-mass_per_m")).toContainText("14.91"); // 19 cm² * 7850 kg/m³ = 14.915
  const steel = await page.getByTestId("result-mass_per_m").innerText();

  await page.getByTestId("field-custom-rho").fill("1000");
  await expect(page.getByTestId("result-mass_per_m")).not.toHaveText(steel);
  await expect(page.getByTestId("result-mass_per_m")).toContainText("1.9"); // 19 cm² * 1000 kg/m³ = 1.9 kg/m

  // the beam tab names the custom material
  await page.getByTestId("tab-beam").click();
  await expect(page.getByText("Custom (edit)")).toBeVisible();
});
