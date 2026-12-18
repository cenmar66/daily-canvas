import { expect, test, type Page } from "@playwright/test";
import { addTask, openPlanner } from "./helpers";

/** Drag a task by its handle and drop it over a point inside `target`. */
async function dragTo(page: Page, title: string, target: ReturnType<Page["locator"]>, yFraction = 0.5) {
  const row = page.locator("[data-task-row]", { hasText: title }).first();
  await row.hover();
  const handle = row.getByRole("button", { name: /Drag to reorder or move/ });
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 10, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * yFraction, { steps: 12 });
  await page.mouse.up();
}

test.describe("drag and drop between sections", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "pointer drag is covered on desktop"));

  test("moves a Must Do into Work To-Dos, with undo", async ({ page }) => {
    await openPlanner(page);
    await addTask(page, "What matters most today?", "Draft the estimate");
    await addTask(page, "Add a work to-do…", "Order supplies");
    await dragTo(page, "Draft the estimate", page.locator("#section-work"), 0.3);
    await expect(page.locator("#section-work").getByText("Draft the estimate")).toBeVisible();
    await expect(page.locator("#section-must").getByText("Draft the estimate")).toHaveCount(0);
    // Landed above the existing item (dropped near the top).
    const titles = await page.locator("#section-work [data-task-row]").allInnerTexts();
    expect(titles.findIndex((t) => t.includes("Draft the estimate"))).toBeLessThan(titles.findIndex((t) => t.includes("Order supplies")));
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("#section-must").getByText("Draft the estimate")).toBeVisible();
  });

  test("dropping on Appointments asks for a time and makes an appointment", async ({ page }) => {
    await openPlanner(page);
    await addTask(page, "What matters most today?", "Meet the adjuster");
    await dragTo(page, "Meet the adjuster", page.locator("#section-appointments"));
    const dialog = page.getByRole("dialog", { name: "Make it an appointment" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Starts").fill("14:30");
    await dialog.getByLabel("Where (optional)").fill("123 Main St");
    await dialog.getByRole("button", { name: "Make appointment" }).click();
    const appts = page.locator("#section-appointments");
    await expect(appts.getByText("Meet the adjuster")).toBeVisible();
    await expect(appts.getByText("2:30 PM")).toBeVisible();
    await expect(page.locator("#section-must").getByText("Meet the adjuster")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("#section-must").getByText("Meet the adjuster")).toBeVisible();
    await expect(appts.getByText("Meet the adjuster")).toHaveCount(0);
  });

  test("still reorders within a section", async ({ page }) => {
    await openPlanner(page);
    await addTask(page, "Add a work to-do…", "First");
    await addTask(page, "Add a work to-do…", "Second");
    await dragTo(page, "Second", page.locator("#section-work [data-task-row]", { hasText: "First" }), 0.1);
    const titles = await page.locator("#section-work [data-task-row]").allInnerTexts();
    expect(titles.findIndex((t) => t.includes("Second"))).toBeLessThan(titles.findIndex((t) => t.includes("First")));
  });
});

test("task details: Make it an appointment (works without dragging)", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await openPlanner(page);
  await addTask(page, "Add a personal to-do…", "Dentist");
  await page.getByRole("button", { name: "Details for Dentist" }).click();
  await page.getByRole("button", { name: "Make it an appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "Make it an appointment" });
  await dialog.getByLabel("Starts").fill("09:00");
  await dialog.getByRole("button", { name: "Make appointment" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("#section-appointments").getByText("Dentist")).toBeVisible();
  await expect(page.locator("#section-personal").getByText("Dentist")).toHaveCount(0);
});

test.describe("dragging the task itself (no handle)", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop"));

  test("drag a task by its title into another section; a plain click still edits", async ({ page }) => {
    await openPlanner(page);
    await addTask(page, "What matters most today?", "Pick up permit");
    const title = page.getByRole("button", { name: "Edit Pick up permit" });
    const from = (await title.boundingBox())!;
    const to = (await page.locator("#section-personal").boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 15, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator("#section-personal").getByText("Pick up permit")).toBeVisible();
    await expect(page.locator("#section-must").getByText("Pick up permit")).toHaveCount(0);
    await expect(page.getByLabel("Task title")).toHaveCount(0); // the drop didn't open editing
    await page.getByRole("button", { name: "Edit Pick up permit" }).click();
    await expect(page.getByLabel("Task title")).toBeVisible();
  });

  test("ticking the checkbox still works and doesn't start a drag", async ({ page }) => {
    await openPlanner(page);
    await addTask(page, "Add a work to-do…", "Tick me");
    const box = page.getByRole("checkbox", { name: /Tick me/ });
    await box.click();
    await expect(box).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".dc-drag-ghost")).toHaveCount(0);
  });
});

test.describe("with finished tasks hidden", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop"));
  const order = async (page: Page, sel: string) => (await page.locator(`${sel} > [data-task-row] button[aria-label^="Edit "]`).allInnerTexts()).map((s) => s.trim());

  test("dragging in Must Do moves the task you grabbed", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dc-hide-done-must", "1"));
    await openPlanner(page);
    for (const t of ["M1", "M2", "M3", "M4"]) await addTask(page, "What matters most today?", t);
    await page.getByRole("checkbox", { name: /: M1$/ }).click();
    await expect.poll(() => order(page, "#section-must ul")).toEqual(["M2", "M3", "M4"]);
    await dragTo(page, "M4", page.locator("#section-must [data-task-row]", { hasText: "M2" }), 0.1);
    await expect.poll(() => order(page, "#section-must ul")).toEqual(["M4", "M2", "M3"]);
  });

  test("Alt+Arrow moves past the right neighbour", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dc-hide-done-must", "1"));
    await openPlanner(page);
    for (const t of ["M1", "M2", "M3"]) await addTask(page, "What matters most today?", t);
    await page.getByRole("checkbox", { name: /: M1$/ }).click();
    await page.getByRole("checkbox", { name: /: M3$/ }).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(() => order(page, "#section-must ul")).toEqual(["M3", "M2"]);
  });

  test("dropping into a section that hides finished tasks lands where you drop", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dc-hide-done-work", "1"));
    await openPlanner(page);
    for (const t of ["W1", "W2", "W3"]) await addTask(page, "Add a work to-do…", t);
    await page.getByRole("checkbox", { name: /: W1$/ }).click();
    await addTask(page, "What matters most today?", "Mover");
    await dragTo(page, "Mover", page.locator("#section-work [data-task-row]", { hasText: "W3" }), 0.1);
    await expect.poll(() => order(page, "#section-work ul")).toEqual(["W2", "Mover", "W3"]);
  });
});
