import { expect, test, type Page } from "@playwright/test";

// "Custom cross section" shape: walls drawn with the shear-flow editor, each with its own thickness and material; used in the section, beam and torsion tabs.

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto("./#/structural?tab=section");
  await expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
});

test.afterAll(async () => page.close());

test("custom cross section: the default channel gives its area and torsion constant; a thicker wall adds area", async () => {
  await page.getByTestId("shape-thin_walled").click();
  await expect(page.getByTestId("shear-canvas")).toBeVisible();
  await expect(page.getByTestId("dimension-fields").getByTestId("field-width")).toHaveCount(0);
  // the material's G applies: no G column in the wall table; each wall has a material (the main one by default)
  await expect(page.getByTestId("shear-wall-0-G")).toHaveCount(0);
  await expect(page.getByTestId("shear-wall-0-material")).toHaveValue("");

  // channel with a 100 mm web and two 50 mm flanges, all 2 mm: A = 200 mm * 2 mm = 400 mm²
  await expect(page.getByTestId("result-area")).toHaveText(/Area A\s*400\s*mm²/);
  await expect(page.getByTestId("result-area")).not.toContainText("n/a");
  await expect(page.getByTestId("result-J_torsion")).not.toContainText("n/a");
  await expect(page.getByTestId("section-drawing")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
  const before = await page.getByTestId("result-area").innerText();

  // a 4 mm first flange adds 50 mm * 2 mm = 100 mm²
  await page.getByTestId("shear-wall-0-h").fill("4");
  await expect(page.getByTestId("result-area")).not.toHaveText(before);
  await expect(page.getByTestId("result-area")).toHaveText(/Area A\s*500\s*mm²/);

  // a section without a wall is flagged and not sent
  await page.getByTestId("shear-walls-table").getByLabel("Delete wall 2").click();
  await page.getByTestId("shear-walls-table").getByLabel("Delete wall 1").click();
  await page.getByTestId("shear-walls-table").getByLabel("Delete wall 0").click();
  await expect(page.getByTestId("shear-error")).toContainText("at least one wall");
});

test("custom cross section: copy from the shear-flow tab", async () => {
  await page.goto("./#/");
  await page.goto("./#/structural?tab=shear");
  await page.getByTestId("shear-preset").selectOption("closed_box");
  await page.getByTestId("tab-section").click();
  await page.getByTestId("shape-thin_walled").click();
  await expect(page.getByTestId("result-area")).toHaveText(/Area A\s*400\s*mm²/); // still the channel
  const channel = await page.getByTestId("result-area").innerText();
  await page.getByTestId("walls-copy-shear").click();
  await expect(page.getByTestId("result-area")).not.toHaveText(channel);
  await expect(page.getByTestId("shear-wall-3-h")).toBeVisible(); // a box has four walls
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("custom cross section: the torsion tab runs with the section from tab 1", async () => {
  await page.getByTestId("tab-torsion").click();
  await expect(page.getByTestId("torsion-error")).toHaveCount(0);
  await expect(page.getByTestId("result-J_T")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("custom cross section: the beam tab runs with the section from tab 1", async () => {
  await page.getByTestId("tab-beam").click();
  await page.getByTestId("calculate").click();
  await expect(page.getByTestId("stress-section")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});
