import { expect, test, type Page } from "@playwright/test";

// Named custom materials, a material per wall of the Custom cross section, tension / compression results per material,
// and the removed drawn polygon.

test.describe.configure({ mode: "serial" });

let page: Page;

const ready = () => expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
const percent = async (testId: string) => Number.parseFloat(/([\d.]+(?:e[+-]?\d+)?)\s*%/.exec(await page.getByTestId(testId).innerText())![1]);

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto("./#/structural?tab=section");
  await ready();
  await page.evaluate(() => localStorage.clear());
});

test.afterAll(async () => page.close());

test("walls of different materials: the stiffness changes and the beam tab shows tension and compression per part", async () => {
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("shape-thin_walled").click();
  // channel with 2 mm walls: A = 200 mm * 2 mm = 400 mm²
  await expect(page.getByTestId("result-area")).toHaveText(/Area A\s*400\s*mm²/);
  await expect(page.getByTestId("composite-note")).toHaveCount(0);
  await expect(page.getByTestId("result-A_geom")).toHaveCount(0);
  const steel = await page.getByTestId("result-EI_y").innerText();
  for (const name of ["EA", "GJ", "y_neutral"]) await expect(page.getByTestId(`result-${name}`)).toBeVisible();

  // a new custom material (named Custom 2) edited with E = 70 GPa (70000 MPa) while the main material stays Steel, then the web wall made of it
  await expect(page.getByTestId("field-material")).toHaveValue("Steel");
  await page.getByTestId("custom-material-new").click();
  await expect(page.getByTestId("field-custom-name")).toHaveValue("Custom 2");
  await page.getByTestId("field-custom-E").fill("70000");
  await expect(page.getByTestId("field-material")).toHaveValue("Steel");
  expect(await page.getByTestId("result-EI_y").innerText()).toBe(steel); // not used yet
  await page.getByTestId("shear-wall-1-material").selectOption("Custom 2");
  await expect(page.getByTestId("result-EI_y")).not.toHaveText(steel);
  await expect(page.getByTestId("composite-note")).toContainText("Transformed section, perfect bond");
  await expect(page.getByTestId("result-A_geom")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  await page.getByTestId("tab-beam").click();
  await page.getByTestId("calculate").click();
  await expect(page.getByTestId("tension-compression")).toBeVisible();
  await expect(page.getByTestId("tc-tension")).toContainText("wall");
  await expect(page.getByTestId("tc-compression")).toContainText("wall");
  await expect(page.getByTestId("result-max_tension")).not.toContainText("—");
  await expect(page.getByTestId("composite-note-beam")).toContainText("Transformed section, perfect bond");
  // the stress view draws every part with its own stress, so σ jumps where the materials meet
  await expect(page.getByTestId("stress-section")).toBeVisible();
  await expect(page.getByTestId("stress-parts")).toContainText("Custom 2");
  await expect(page.getByTestId("stress-part-row")).toHaveCount(3);
  await expect(page.getByTestId("stress-part-block").first()).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("a low compressive strength of the web material governs the compression utilisation", async () => {
  await page.getByTestId("tab-section").click();
  await page.getByTestId("material-tab-Custom 2").click();
  await page.getByTestId("field-custom-fc").fill("20");
  await expect(page.getByTestId("field-material")).toHaveValue("Steel");

  await page.getByTestId("tab-beam").click();
  await page.getByTestId("calculate").click();
  await expect(page.getByTestId("util-compression-part")).toContainText("wall 1 (Custom 2)");
  await expect(page.getByTestId("util-compression-part")).toContainText("f_c = 20");
  await expect(page.getByTestId("util-tension-part")).not.toContainText("Custom 2");
  const [tension, compression, overall] = [await percent("result-utilisation_tension"), await percent("result-utilisation_compression"), await percent("result-utilisation")];
  expect(compression).toBeGreaterThan(tension);
  expect(overall).toBeCloseTo(compression, 0);
});

test("one material with f_c below f_t: compression governs and shows the strength", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("field-material").selectOption("Custom");
  await page.getByTestId("field-custom-ft").fill("400");
  await page.getByTestId("field-custom-fc").fill("100");
  await page.getByTestId("tab-beam").click();
  await page.getByTestId("calculate").click();
  await expect(page.getByTestId("util-compression-part")).toContainText("f_c = 100");
  await expect(page.getByTestId("util-tension-part")).toContainText("f_t = 400");
  // one material: no part names and no composite note
  await expect(page.getByTestId("composite-note-beam")).toHaveCount(0);
  await expect(page.getByTestId("stress-parts")).toHaveCount(0);
  expect(await percent("result-utilisation_compression")).toBeGreaterThan(await percent("result-utilisation_tension"));
});

test("an old link with the drawn polygon shows a notice and the default section", async () => {
  await page.goto("./#/");
  const old = { section: { shape: "custom", points: [{ z: 0, y: 0 }, { z: 0.1, y: 0 }, { z: 0.1, y: 0.01 }], holes: [] } };
  await page.goto(`./#/structural?tab=section&i=${Buffer.from(JSON.stringify(old)).toString("base64url")}`);
  await expect(page.getByTestId("removed-shape-notice")).toContainText("drawn polygon was removed");
  await expect(page.getByTestId("removed-shape-notice")).toContainText("Custom cross section");
  await expect(page.getByTestId("shape-custom")).toHaveCount(0);
  await expect(page.getByTestId("shape-i_beam")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("shape-thin_walled")).toContainText("Custom cross section");
  await expect(page.getByTestId("result-area")).toBeVisible();
  await page.getByTestId("removed-shape-dismiss").click();
  await expect(page.getByTestId("removed-shape-notice")).toHaveCount(0);
});

test("custom materials: create, rename, reject duplicate names, delete, and they persist after a reload", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  const select = page.getByTestId("field-material");

  await select.selectOption("__new_material__");
  await expect(select).toHaveValue("Custom 2");
  await page.getByTestId("field-custom-name").fill("Titanium");
  await expect(select).toHaveValue("Titanium");
  await page.getByTestId("field-custom-E").fill("110000");

  // names stay unique: the typed duplicate is flagged and not applied
  await page.getByTestId("field-custom-name").fill("Custom");
  await expect(page.getByTestId("custom-name-error")).toContainText("already");
  await expect(select).toHaveValue("Titanium");
  await page.getByTestId("field-custom-name").fill("Titanium");
  await expect(page.getByTestId("custom-name-error")).toHaveCount(0);

  // a third material, then delete it again: the main material falls back to Steel
  await select.selectOption("__new_material__");
  await expect(select).toHaveValue("Custom 2");
  await page.getByTestId("custom-material-delete").click();
  await expect(select).toHaveValue("Steel");
  await expect(select.locator('option[value="Custom 2"]')).toHaveCount(0);
  await expect(select.locator('option[value="Titanium"]')).toHaveCount(1);

  await page.reload();
  await ready();
  await expect(select.locator('option[value="Titanium"]')).toHaveCount(1);
  await expect(select.locator('option[value="Custom"]')).toHaveCount(1);
  await page.getByTestId("custom-materials-toggle").click(); // collapsed: no custom material is in use
  await page.getByTestId("material-tab-Titanium").click();
  await expect(page.getByTestId("field-custom-E")).toHaveValue("110000");

  // deleting Custom (from the editor, main material untouched) leaves Titanium, the last custom material, which cannot be deleted
  await page.getByTestId("material-tab-Custom").click();
  await page.getByTestId("custom-material-delete").click();
  await expect(select.locator('option[value="Custom"]')).toHaveCount(0);
  await expect(page.getByTestId("material-tab-Custom")).toHaveCount(0);
  await expect(select).toHaveValue("Steel");
  await expect(page.getByTestId("field-custom-name")).toHaveValue("Titanium");
  await expect(page.getByTestId("custom-material-delete")).toBeDisabled();
});
