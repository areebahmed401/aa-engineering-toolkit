import { expect, test, type Page } from "@playwright/test";

// Tab 1 · Beam design: section varying along the beam (segments, taper), lightweighting holes and saved presets, used by
// 2 · Loading and by the shear-flow tab's "From beam design" source.

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto("./#/structural?tab=section");
  await expect(page.locator('[data-testid="engine-status"]').first()).toHaveAttribute("data-stage", "ready", { timeout: 180_000 });
});

test.afterAll(async () => page.close());

test("constant beam: unchanged inputs, preview with mass, Loading as before", async () => {
  await expect(page.getByRole("heading", { level: 1, name: "Beam design" })).toBeVisible();
  await expect(page.getByTestId("design-mode-constant")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("design-segment-count")).toHaveCount(0);
  await expect(page.getByTestId("dimension-fields")).toBeVisible();
  await expect(page.getByTestId("beam-preview")).toBeVisible();
  await expect(page.getByTestId("design-mass")).toContainText("kg");
  await expect(page.getByTestId("chart-elevation")).toBeVisible();

  // default cantilever, 10 kN at x = 1 m: R_A = 10 kN
  await page.getByTestId("tab-beam").click();
  await expect(page.getByRole("heading", { level: 1, name: "Loading" })).toBeVisible();
  await expect(page.getByTestId("loading-length")).toContainText("2 m");
  await expect(page.getByTestId("result-Ay")).toContainText("10");
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("segments with a taper and a hole reach the Loading tab", async () => {
  await page.getByTestId("tab-section").click();
  await page.getByTestId("design-mode-segments").click();
  await expect(page.getByTestId("segment-0")).toBeVisible();
  await expect(page.getByTestId("design-segment-count")).toHaveValue("1");
  // segment 1 is the main section: its fields edit it
  await expect(page.getByTestId("segment-0-shape")).toHaveValue("i_beam");
  await expect(page.getByTestId("dimension-fields")).toHaveCount(0);
  await page.getByTestId("design-segment-count").fill("2");
  await expect(page.getByTestId("segment-1-x_start")).toHaveValue("1");
  await page.getByTestId("segment-1-tapered").check();
  await page.getByTestId("segment-1-end-height").fill("100"); // clear web height 200 → 100 mm
  await page.getByTestId("design-add-hole").click();
  await page.getByTestId("hole-0-x").fill("0.5");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);
  await expect(page.getByTestId("beam-preview")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // a gap is caught before Python
  await page.getByTestId("segment-1-x_start").fill("1.2");
  await expect(page.getByTestId("design-segment-error")).toContainText("Gap between segments 1 and 2");
  await page.getByTestId("segment-1-x_start").fill("1");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);

  await page.getByTestId("tab-beam").click();
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
  await expect(page.getByTestId("chart-elevation")).toBeVisible();
  await expect(page).toHaveURL(/i=/);
});

test("shear flow takes the beam-design section at x, with Q3 from the Loading tab", async () => {
  await page.getByTestId("tab-shear").click();
  await page.getByTestId("shear-source-beam").click();
  await page.getByTestId("shear-x-value").fill("0.25");
  await expect(page.getByTestId("shear-beam-side")).toBeVisible();
  // cantilever: V = R_A = 10 kN left of the load → Q3 = +10 kN (x3 down)
  await expect(page.getByTestId("shear-beam-q3")).toContainText("V(x");
  await expect(page.getByTestId("shear-Q3")).toHaveValue("10000");
  await expect(page.getByTestId("shear-used-section")).toBeVisible();
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // the user's own Q3
  await page.getByTestId("shear-use-beam").uncheck();
  await page.getByTestId("shear-Q3").fill("500");
  await expect(page.getByTestId("shear-Q3")).toHaveValue("500");

  // x inside the hole at 0.5 m: the tool's error is shown
  await page.getByTestId("shear-x-value").fill("0.5");
  await expect(page.getByTestId("run-error")).toBeVisible();

  // back to the drawn section: the editor returns
  await page.getByTestId("shear-source-drawn").click();
  await expect(page.getByTestId("shear-canvas")).toBeVisible();
});

test("a preset restores the span, the segments and the loads", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("field-length").fill("3");
  await page.getByTestId("design-mode-segments").click();
  await page.getByTestId("design-segment-count").fill("2");
  await expect(page.getByTestId("segment-1-x_start")).toHaveValue("1.5");
  await page.getByTestId("segment-1-shape").selectOption("rectangular_tube");

  await page.getByTestId("tab-beam").click();
  await page.getByTestId("add-moment").click();
  await expect(page.getByTestId("load-1-kind")).toHaveValue("moment");

  await page.getByTestId("tab-section").click();
  await page.getByTestId("preset-save").click();
  await page.getByTestId("preset-name").fill("test preset");
  await page.getByTestId("preset-save-confirm").click();
  await expect(page.getByTestId("preset-select")).toHaveValue("test preset");

  // change the setup, then load the preset back
  await page.getByTestId("field-length").fill("5");
  await page.getByTestId("design-mode-constant").click();
  await expect(page.getByTestId("segment-1")).toHaveCount(0);
  await page.getByTestId("preset-select").selectOption("");
  await page.getByTestId("preset-select").selectOption("test preset");
  await expect(page.getByTestId("field-length")).toHaveValue("3");
  await expect(page.getByTestId("design-mode-segments")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("segment-1-shape")).toHaveValue("rectangular_tube");
  await page.getByTestId("tab-beam").click();
  await expect(page.getByTestId("loading-length")).toContainText("3 m");
  await expect(page.getByTestId("load-1-kind")).toHaveValue("moment");

  // saving under the same name asks first
  await page.getByTestId("tab-section").click();
  await page.getByTestId("preset-save").click();
  await page.getByTestId("preset-name").fill("test preset");
  await page.getByTestId("preset-save-confirm").click();
  await expect(page.getByTestId("preset-overwrite-note")).toBeVisible();
  await page.getByTestId("preset-overwrite").click();
  await expect(page.getByTestId("preset-message")).toContainText("Saved");
});
