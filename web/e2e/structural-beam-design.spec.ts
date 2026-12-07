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
  await expect(page.getByTestId("loading-length")).toContainText("2000 mm");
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
  await page.getByTestId("segment-1-header").click(); // an accordion: only the open segment shows its fields
  await expect(page.getByTestId("segment-1-x_start")).toHaveValue("1000");
  await page.getByTestId("segment-1-tapered").check();
  await page.getByTestId("segment-1-end-height").fill("100"); // clear web height 200 → 100 mm
  await page.getByTestId("design-add-hole").click();
  await page.getByTestId("hole-0-x").fill("500");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);
  await expect(page.getByTestId("beam-preview")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // a gap is caught before Python
  await page.getByTestId("segment-1-x_start").fill("1200");
  await expect(page.getByTestId("design-segment-error")).toContainText("Gap between segments 1 and 2");
  await page.getByTestId("segment-1-x_start").fill("1000");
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
  await page.getByTestId("shear-x-value").fill("250");
  await expect(page.getByTestId("shear-x")).toBeVisible(); // the beam-shaped slider
  // cantilever: V = R_A = 10 kN left of the load → Q3 = +10 kN (x3 down)
  await expect(page.getByTestId("shear-beam-q3")).toContainText("V(x");
  await expect(page.getByTestId("shear-Q3")).toHaveValue("10");
  await expect(page.getByTestId("shear-used-section")).toBeVisible();
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // the user's own Q3
  await page.getByTestId("shear-use-beam").uncheck();
  await page.getByTestId("shear-Q3").fill("5");
  await expect(page.getByTestId("shear-Q3")).toHaveValue("5");

  // x inside the hole at 0.5 m: the tool's error is shown
  await page.getByTestId("shear-x-value").fill("500");
  await expect(page.getByTestId("run-error")).toBeVisible();

  // back to the drawn section: the editor returns
  await page.getByTestId("shear-source-drawn").click();
  await expect(page.getByTestId("shear-canvas")).toBeVisible();
});

test("a preset restores the span, the segments and the loads", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("field-length").fill("3000");
  await page.getByTestId("design-mode-segments").click();
  await page.getByTestId("design-segment-count").fill("2");
  await page.getByTestId("segment-1-header").click();
  await expect(page.getByTestId("segment-1-x_start")).toHaveValue("1500");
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
  await page.getByTestId("field-length").fill("5000");
  await page.getByTestId("design-mode-constant").click();
  await expect(page.getByTestId("segment-1")).toHaveCount(0);
  // the preset is still selected: Reload brings it back (picking the same name fires no change)
  await page.getByTestId("preset-reload").click();
  await expect(page.getByTestId("preset-message")).toContainText('Loaded "test preset"');
  await expect(page.getByTestId("field-length")).toHaveValue("3000");
  await expect(page.getByTestId("design-mode-segments")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("segment-1-header").click();
  await expect(page.getByTestId("segment-1-shape")).toHaveValue("rectangular_tube");
  await page.getByTestId("tab-beam").click();
  await expect(page.getByTestId("loading-length")).toContainText("3000 mm");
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

test("each segment can be a Custom cross section with its own drawing", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await expect(page.getByTestId("design-mode-constant")).toHaveAttribute("aria-checked", "true");

  // segment 1 is the main section: the default channel (50 x 100 mm)
  await page.getByTestId("shape-thin_walled").click();
  await page.getByTestId("design-mode-segments").click();
  await page.getByTestId("design-segment-count").fill("2");
  const seg = page.getByTestId("segment-1");
  await seg.getByTestId("segment-1-header").click();
  await expect(seg.getByTestId("segment-1-x_start")).toHaveValue("1000");

  // a Custom cross section is offered for every segment; it starts as a copy of the main drawing and has its own editor
  await seg.getByTestId("segment-1-shape").selectOption("circle");
  await expect(seg.getByTestId("shear-canvas")).toHaveCount(0);
  await seg.getByTestId("segment-1-shape").selectOption("thin_walled");
  await expect(seg.getByTestId("segment-1-drawing")).toBeVisible();
  await expect(seg.getByTestId("shear-canvas")).toBeVisible();
  await expect(seg.getByTestId("shear-node-0-x2")).toHaveValue("50");

  // moving a node of segment 2 leaves the main drawing (segment 1) alone: its channel becomes 100 x 100 mm
  await seg.getByTestId("shear-node-0-x2").fill("100");
  await expect(page.getByTestId("shear-node-0-x2").last()).toHaveValue("50");
  await expect(seg.getByTestId("shear-node-0-x2")).toHaveValue("100");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);
  await expect(page.getByTestId("beam-preview")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // the drawing can be collapsed
  await seg.getByTestId("segment-1-drawing-toggle").click();
  await expect(seg.getByTestId("shear-canvas")).toHaveCount(0);
  await seg.getByTestId("segment-1-drawing-toggle").click();
  await expect(seg.getByTestId("shear-canvas")).toBeVisible();

  await page.getByTestId("tab-beam").click();
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);

  // shear flow from the beam design: the sketch of the analysed section follows the segment x lies in
  const aspect = () => page.getByTestId("shear-used-section").evaluate((svg) => {
    const xs: number[] = [];
    const ys: number[] = [];
    svg.querySelectorAll("line").forEach((l) => {
      xs.push(Number(l.getAttribute("x1")), Number(l.getAttribute("x2")));
      ys.push(Number(l.getAttribute("y1")), Number(l.getAttribute("y2")));
    });
    return (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
  });
  await page.getByTestId("tab-shear").click();
  await page.getByTestId("shear-source-beam").click();
  await page.getByTestId("shear-x-value").fill("1500");
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
  await expect.poll(aspect).toBeCloseTo(1, 1); // segment 2: 100 x 100 mm
  await page.getByTestId("shear-x-value").fill("500");
  await expect.poll(aspect).toBeCloseTo(0.5, 1); // segment 1: the main channel, 50 x 100 mm
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("segments are an accordion; a section can be copied and saved as a section preset", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("design-mode-segments").click();
  await page.getByTestId("design-segment-count").fill("3");
  const header = (k: number) => page.getByTestId(`segment-${k}-header`);
  const body = (k: number) => page.getByTestId(`segment-${k}-body`);

  // one line per segment; exactly one body open, segment 1 first
  await expect(header(0)).toContainText("Segment 1 · 0–");
  await expect(header(1)).toContainText("Segment 2 · ");
  await expect(header(2)).toContainText("–2000 mm · I-beam");
  await expect(header(0)).toHaveAttribute("aria-expanded", "true");
  await expect(header(1)).toHaveAttribute("aria-expanded", "false");
  await expect(body(0)).toBeVisible();
  await expect(body(1)).toHaveCount(0);
  await expect(body(2)).toHaveCount(0);
  await header(1).click();
  await expect(body(1)).toBeVisible();
  await expect(body(0)).toHaveCount(0);
  await expect(body(2)).toHaveCount(0);
  await expect(header(0)).toHaveAttribute("aria-expanded", "false");
  await expect(header(1)).toHaveAttribute("aria-expanded", "true");

  // segment 2 becomes a rectangular tube; copy it into segment 3 (the x range stays)
  await page.getByTestId("segment-1-shape").selectOption("rectangular_tube");
  await expect(header(1)).toContainText("Rectangular tube");
  await expect(header(2)).not.toContainText("Rectangular tube");
  await header(2).click();
  await expect(body(1)).toHaveCount(0);
  await page.getByTestId("segment-2-copy").selectOption({ label: "Segment 2" });
  await expect(header(2)).toContainText("Rectangular tube");
  await expect(header(2)).toContainText("–2000 mm");
  await expect(page.getByTestId("segment-2-shape")).toHaveValue("rectangular_tube");

  // save segment 2's section as the preset "S2" and load it into segment 1 (the main section)
  await header(1).click();
  await page.getByTestId("segment-1-section-preset-save").click();
  await page.getByTestId("segment-1-section-preset-name").fill("S2");
  await page.getByTestId("segment-1-section-preset-save-confirm").click();
  await expect(page.getByTestId("segment-1-section-preset-message")).toContainText("Saved");
  await header(0).click();
  await expect(header(0)).not.toContainText("Rectangular tube");
  await page.getByTestId("segment-0-section-preset-select").selectOption("S2");
  await expect(header(0)).toContainText("Rectangular tube");
  await expect(page.getByTestId("segment-0-shape")).toHaveValue("rectangular_tube");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);
  await expect(page.getByTestId("beam-preview")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("the beam slider picks the section at x on Loading, Beam design and Shear flow", async () => {
  await page.goto("./#/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  // two segments (web 200 mm, then 100 mm) and a hole at x = 500 mm in segment 1
  await page.getByTestId("design-mode-segments").click();
  await page.getByTestId("design-segment-count").fill("2");
  await page.getByTestId("segment-1-header").click();
  await page.getByTestId("segment-1-start-height").fill("100");
  await page.getByTestId("design-add-hole").click();
  await page.getByTestId("hole-0-x").fill("500");
  await expect(page.getByTestId("design-segment-error")).toHaveCount(0);
  await expect(page.getByTestId("beam-preview")).toBeVisible();

  // Beam design: the property table follows x (segment 1, segment 2, the hole)
  const slider = page.getByTestId("design-x");
  await expect(slider).toHaveAttribute("role", "slider");
  await expect(page.getByTestId("slider-hole")).toHaveCount(1);
  const area = page.getByTestId("result-area");
  await expect(area).toContainText("mm²");
  const a1 = await area.innerText();
  await page.getByTestId("design-x-value").fill("1500");
  await expect(area).not.toHaveText(a1);
  const a2 = await area.innerText();
  await page.getByTestId("design-x-value").fill("500");
  await expect(area).not.toHaveText(a2);
  await expect(area).not.toHaveText(a1);
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await expect.poll(() => area.innerText()).toBe(a1);

  // Loading: the keyboard moves x; the drawn section depth and the fibre stresses follow
  await page.getByTestId("tab-beam").click();
  await expect(page.getByTestId("stress-section")).toBeVisible();
  const x = page.getByTestId("stress-x");
  const depth = page.getByTestId("stress-section-depth");
  const top = page.getByTestId("stress-top-value");
  await x.focus();
  await page.keyboard.press("Home");
  await expect(page.getByTestId("stress-x-readout")).toContainText("x = 0 ");
  await expect(depth).toContainText("mm");
  const d1 = await depth.innerText();
  const s1 = await top.innerText();
  await page.keyboard.press("End");
  await expect(x).toHaveAttribute("aria-valuenow", "2000");
  await expect(depth).not.toHaveText(d1);
  await expect(top).not.toHaveText(s1);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("stress-x-readout")).toContainText("x = 10 ");
  await expect(depth).toHaveText(d1);
  await expect(top).not.toHaveText(s1);

  // Shear flow from the beam design still works with the slider
  await page.getByTestId("tab-shear").click();
  await page.getByTestId("shear-source-beam").click();
  const sx = page.getByTestId("shear-x");
  await sx.focus();
  await page.keyboard.press("End");
  for (let k = 0; k < 5; k++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(sx).toHaveAttribute("aria-valuenow", "1500");
  await expect(page.getByTestId("shear-x-value")).toHaveValue("1500");
  await expect(page.getByTestId("results")).toBeVisible();
  await expect(page.getByTestId("run-error")).toHaveCount(0);
});

test("a load with an error hides the last results instead of showing another beam's numbers", async () => {
  await page.evaluate(() => localStorage.clear());
  await page.goto("./#/structural?tab=section");
  await page.getByTestId("field-length").fill("4000");
  await page.getByTestId("tab-beam").click();
  await page.getByTestId("load-0-kind").selectOption("point");
  await page.getByTestId("load-0-value").fill("16");
  await page.getByTestId("load-0-x").fill("2000");
  await expect(page.getByTestId("result-utilisation")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("load-0-x").fill("9000"); // outside the 4 m span
  await expect(page.getByTestId("beam-load-error")).toBeVisible();
  await expect(page.getByTestId("result-utilisation")).toHaveCount(0);
  await page.getByTestId("load-0-x").fill("1000");
  await expect(page.getByTestId("beam-load-error")).toHaveCount(0);
  await expect(page.getByTestId("result-utilisation")).toBeVisible({ timeout: 60_000 });
});
