import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { API_URL, FIXED_LINE, api, makeEmitter, removeEmitter, signIn } from "./helpers";

/** An Emitter's XML export, as base64 (to compare byte for byte, the zip's timestamps aside). */
async function exportXml(page: Page, emitterId: string): Promise<string> {
  return page.evaluate(
    async ([url, id]) => {
      const csrf = document.cookie.split("; ").find((c) => c.startsWith("csrf_token="))?.split("=")[1];
      const r = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf ?? "") },
        body: JSON.stringify({ emitter_ids: [id] }),
      });
      if (!r.ok) throw new Error(`export ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      // The zip's own timestamps (when it was made) blanked: only what's in it is compared.
      for (let i = 0; i + 4 <= bytes.length; i++) {
        if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b) continue;
        const at = bytes[i + 2] === 3 && bytes[i + 3] === 4 ? 10 : bytes[i + 2] === 1 && bytes[i + 3] === 2 ? 12 : -1;
        if (at > 0) bytes.fill(0, i + at, i + at + 4);
      }
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    },
    [`${API_URL}/emitters/export/xml`, emitterId] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("edit a Mode, then save the Emitter as a version", async ({ page }) => {
  const emitter = await makeEmitter(page, ["Search 1", "Search 2"]);
  await page.goto(`/emitters/${emitter.id}`);
  await expect(page.getByRole("heading", { name: emitter.name })).toBeVisible();

  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();

  await page.getByRole("button", { name: "Actions for Search 1" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Track 1");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Actions for Track 1" })).toBeVisible();

  await page.getByRole("button", { name: "Save version", exact: true }).click();
  const save = page.getByRole("dialog");
  await save.locator("input, textarea").first().fill("Renamed Search 1");
  await save.locator("button.primary").last().click();
  await expect(page.getByText(/Last saved as v1/)).toBeVisible();

  await removeEmitter(page, emitter.id);
});

test("log a test run and open it", async ({ page }) => {
  const emitter = await makeEmitter(page);
  await page.goto(`/emitters/${emitter.id}/tests/new`);
  await page.getByLabel("Title").fill("E2E bench run");
  await page.getByRole("textbox", { name: /^Simulation created/ }).fill("01.10.2026");
  await page.getByLabel(/Received power/i).fill("-40");
  // No SIM Test Lines on a new Emitter, so the run takes an overall result.
  await page.getByRole("combobox", { name: /set it manually/ }).selectOption("Pass");
  await page.getByRole("button", { name: "Log test run" }).click();

  await expect(page).toHaveURL(new RegExp(`/emitters/${emitter.id}/tests/[0-9a-f-]+`));
  await expect(page.getByRole("heading", { name: "E2E bench run" })).toBeVisible();
  await expect(page.getByText("-40 dBFS")).toBeVisible();
  await expect(page.locator(".test-result-badge", { hasText: "Pass" }).first()).toBeVisible();

  await removeEmitter(page, emitter.id);
});

test("pick a style in Settings, kept after a reload", async ({ page }) => {
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Settings…" }).click();
  await page.getByRole("radio", { name: /Instrument/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-style", "instrument");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-style", "instrument");

  // Back to the default, so the next run starts the same.
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Settings…" }).click();
  await page.getByRole("radio", { name: /Workbench/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-style", "workbench");
});

test("ambiguity check: the verdict, and a suggested edit opens the Mode filled in", async ({ page }) => {
  const emitter = await makeEmitter(page, ["Search 1"]);
  const [group] = await api<{ id: string }[]>(page, "GET", `/emitters/${emitter.id}/ew-groups`);
  const [source] = await api<{ id: string }[]>(page, "GET", `/emitters/${emitter.id}/sources`);
  // Half of Search 1's RF (2,900–3,100) overlaps Search 2's (3,000–3,200); the rest is the same.
  await api(page, "POST", `/ew-groups/${group.id}/modes`, {
    source_id: source.id,
    name: "Search 2",
    pri_type: "fixed",
    line: { ...FIXED_LINE, rf_min_mhz: 3000, rf_max_mhz: 3200 },
  });
  await api(page, "POST", `/emitters/${emitter.id}/versions`, { change_summary: "Two Modes" });

  await page.goto(`/ambiguity/emitter/${emitter.id}`);
  await page.getByRole("button", { name: "Run the check" }).click();
  const detail = page.locator(".amb-detail");
  await expect(detail.getByText("Only RF 50% — the rest overlap fully")).toBeVisible();
  await expect(detail.getByText("To tell them apart")).toBeVisible();

  await detail.getByRole("button", { name: "Edit like this…" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /Edit Search/ })).toBeVisible();
  // Search 1's max down to Search 2's min (no deltas), or Search 2's min up to Search 1's max.
  const max = await dialog.getByLabel("RF max (MHz)").inputValue();
  const min = await dialog.getByLabel("RF min (MHz)").inputValue();
  expect(max === "3000" || min === "3100", `RF ${min}–${max}`).toBe(true);
  await page.keyboard.press("Escape");

  await removeEmitter(page, emitter.id);
});

test("priorities: set one in the overview, and it's on the Emitter", async ({ page }) => {
  const emitter = await makeEmitter(page);
  await api(page, "DELETE", `/emitters/${emitter.id}/checkout`);
  await page.goto("/priorities");
  await page.getByLabel("Find an Emitter, EW Group or Platform").fill(emitter.name);
  const cell = page.getByLabel(`Priority of ${emitter.name} › Search`);
  await cell.fill("7");
  await cell.press("Enter");
  await expect(page.getByText(/1 changed\. Now editing: E2E Radar/)).toBeVisible();
  const [group] = await api<{ threat_priority: number | null }[]>(page, "GET", `/emitters/${emitter.id}/ew-groups`);
  expect(group.threat_priority).toBe(7);
  await removeEmitter(page, emitter.id);
});

test("Emitters list: sorted by status, and a status hidden from the Status column's right-click menu", async ({ page }) => {
  const emitter = await makeEmitter(page);
  await page.goto("/emitters");
  const statusHeader = page.locator(".emitters-table th", { hasText: /^Status/ });
  await expect(statusHeader).toContainText("▲");
  await page.getByLabel("Filter by name or designation").fill(emitter.name);
  const row = page.getByRole("row", { name: new RegExp(emitter.name) });
  const status = (await row.locator(".status-badge").innerText()).trim();

  await statusHeader.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Choose statuses to show" });
  await menu.getByRole("menuitemcheckbox", { name: new RegExp(`^${status}`) }).uncheck();
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Statuses: \d+ of \d+/ })).toBeVisible();

  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByLabel("Filter by name or designation").fill(emitter.name);
  await expect(row).toHaveCount(1);
  await removeEmitter(page, emitter.id);
});

test("pages refresh after a change: a new Element shows in Element coverage without reloading", async ({ page }) => {
  const emitter = await makeEmitter(page);
  await page.goto(`/emitters/${emitter.id}?tab=setup`);
  const coverage = page.locator("h2", { hasText: "Element coverage" });
  await expect(coverage).toContainText("nothing to check until the Sources have Elements");

  await page.getByRole("button", { name: "Datasheet", exact: true }).click();
  await page.getByLabel("RF min (MHz)").fill("2950");
  await page.getByLabel("RF max (MHz)").fill("3000");
  await page.getByRole("button", { name: "Add RF" }).click();
  await expect(page.getByRole("status")).toContainText("Added RF 2950–3000 MHz");
  await page.getByRole("button", { name: "Close" }).click();

  // The Mode's RF (FIXED_LINE) covers it — counted with no reload.
  await expect(coverage).toContainText("1 of 1 Elements covered");
  await removeEmitter(page, emitter.id);
});

test("Import JSON shows a preview first, and imports only when asked", async ({ page }) => {
  const emitter = await makeEmitter(page);
  const file = {
    file: "preview-e2e.xml",
    notation: "E2E",
    parametric_sets: [
      {
        set_id: "E2E-SET",
        date_last_updated: "10-06-2015 17:19:28 GMT",
        groups: [
          { type: "sequence", name: "Train", steps: [{ "step-num": "1", "pri-value": { min: "800", max: "800" } }, { "step-num": "2", "pri-value": { min: "900", max: "900" } }] },
          { type: "sequence", name: "Scan only", steps: [{ "step-num": "1", "scan-value": { min: "2", max: "4" } }] },
        ],
      },
    ],
  };
  await page.goto(`/emitters/${emitter.id}?tab=setup`);
  await page.getByRole("button", { name: "More ways to add Sources" }).click();
  await page.getByRole("menuitem", { name: "Import JSON…" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Select JSON file" }).click();
  await (await chooser).setFiles({ name: "e2e.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });

  const preview = page.getByLabel("What the import would make");
  await expect(preview).toContainText("would make 1 Source with 0 Elements and 1 sequence");
  await expect(preview).toContainText("Sequence 'Scan only' in 'E2E-SET': no step has an RF, PRI or PW");
  await expect(page.getByRole("row", { name: /E2E-SET/ })).toBeVisible();
  // Nothing saved yet.
  expect(await api<unknown[]>(page, "GET", `/emitters/${emitter.id}/sources`)).toHaveLength(1);

  await page.getByRole("button", { name: "Import 1 Source" }).click();
  await expect(page.getByText("1 thing in the file couldn't be read and was left out:")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  // The Sources list shows it without reloading.
  await expect(page.getByRole("button", { name: "E2E-SET", exact: true })).toBeVisible();
  await removeEmitter(page, emitter.id);
});

test("a collapsed generation batch shows its lowest and highest RF, PRI and PW", async ({ page }) => {
  const emitter = await makeEmitter(page, []);
  const [group] = await api<{ id: string }[]>(page, "GET", `/emitters/${emitter.id}/ew-groups`);
  const [source] = await api<{ id: string }[]>(page, "GET", `/emitters/${emitter.id}/sources`);
  const add = (body: object) => api<{ id: string }>(page, "POST", `/emitters/${emitter.id}/sources/${source.id}/elements`, body);
  const rf = [await add({ element_type: "rf", value_min: 9000, value_max: 9100 }), await add({ element_type: "rf", value_min: 9400, value_max: 9500 })];
  const pw = [await add({ element_type: "pw", value_min: 0.5, value_max: 1.5 })];
  const pri = [await add({ element_type: "pri", value_min: 200, value_max: 210 }), await add({ element_type: "pri", value_min: 300, value_max: 320 })];
  await api(page, "POST", `/emitters/${emitter.id}/sources/${source.id}/elements/cartesian-product`, {
    ew_group_id: group.id,
    rf_element_ids: rf.map((e) => e.id),
    pw_element_ids: pw.map((e) => e.id),
    pri_element_ids: pri.map((e) => e.id),
    name_prefix: "Sweep",
  });
  await page.evaluate(() => localStorage.setItem("modesCollapseBatches", "true"));
  await page.goto(`/emitters/${emitter.id}`);

  const row = page.locator("tr.batch-summary-row").filter({ hasText: "Sweep — 4 Modes" });
  await expect(row).toBeVisible();
  const cells = await row.locator("td.batch-span").allTextContents();
  for (const v of ["9000", "9500", "200", "320", "0.5", "1.5"]) expect(cells).toContain(v);

  await removeEmitter(page, emitter.id);
});

test("test run results: a long stagger wraps inside its cell, folds, and a bare run says so", async ({ page }) => {
  const emitter = await makeEmitter(page);
  const [mode] = await api<{ id: string }[]>(page, "GET", `/emitters/${emitter.id}/modes`);
  const steps = Array.from({ length: 30 }, (_, i) => 100 + i * 11.25);
  const run = await api<{ id: string }>(page, "POST", `/emitters/${emitter.id}/test-records`, {
    test_type: "simulation",
    simulation_created_date: "2026-10-01",
    title: "Long stagger",
    test_date: "2026-11-01",
    received_power_dbfs: -40,
    mode_results: [
      {
        mode_id: mode.id,
        result: "partial",
        notes: "A note long enough to need the column to itself, so it shows whether the steps run into it.",
        observed_values: [{ rf_mean_mhz: 3000, pw_mean_us: 0.7, pri_type: "stagger", pri_stagger_values_us: steps, frame_time_us: 7893.75 }],
      },
    ],
  });
  await page.goto(`/emitters/${emitter.id}/tests/${run.id}`);
  const cell = page.locator(".run-results-table td").filter({ has: page.locator(".obs-steps") });
  await expect(cell.locator(".obs-steps li")).toHaveCount(12);
  await cell.getByRole("button", { name: "Show all 30 steps" }).click();
  await expect(cell.locator(".obs-steps li")).toHaveCount(30);
  // Every step stays inside the parameters cell — none runs into Notes.
  const box = (await cell.boundingBox())!;
  for (const li of await cell.locator(".obs-steps li").all()) {
    const b = (await li.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
  }

  const bare = await api<{ id: string }>(page, "POST", `/emitters/${emitter.id}/test-records`, {
    test_type: "simulation",
    simulation_created_date: "2026-10-01",
    title: "Result only",
    test_date: "2026-11-01",
    received_power_dbfs: -40,
    result: "pass",
  });
  await page.goto(`/emitters/${emitter.id}/tests/${bare.id}`);
  await expect(page.getByRole("heading", { name: "Only the overall result was logged" })).toBeVisible();
  await removeEmitter(page, emitter.id);
});

test("statuses: quick ↑/↓ clicks show at once and are saved as one order", async ({ page }) => {
  type Def = { id: string; label: string; entity_type: string };
  const before = (await api<Def[]>(page, "GET", "/statuses")).filter((s) => s.entity_type === "emitter");
  await page.goto("/admin/statuses");
  const rows = page.locator(".admin-statuses tbody tr");
  await expect(rows).toHaveCount(before.length);
  let saves = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/statuses/reorder")) saves++;
  });
  // The first status down three places, quickly.
  for (let i = 0; i < 3; i++) await rows.nth(i).locator('button[aria-label$=" down"]').click();
  await expect(rows.nth(3)).toContainText(before[0].label);
  await expect.poll(() => saves, { timeout: 5000 }).toBe(1);
  await expect
    .poll(async () => (await api<Def[]>(page, "GET", "/statuses")).filter((s) => s.entity_type === "emitter")[3].id)
    .toBe(before[0].id);
  await page.waitForTimeout(800);
  expect(saves).toBe(1);
  // Put it back as it was.
  await api(page, "POST", "/statuses/reorder", { entity_type: "emitter", ids: before.map((s) => s.id) });
});

test("Emitter page: a hidden tab isn't refetched after a change, and is fresh when shown", async ({ page }) => {
  const emitter = await makeEmitter(page);
  const [mode] = await api<{ id: string; ew_group_id: string }[]>(page, "GET", `/emitters/${emitter.id}/modes`);
  await page.goto(`/emitters/${emitter.id}?tab=audit`);
  await expect(page.getByRole("button", { name: "Audit", exact: true })).toHaveClass(/active/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Modes/ }).click();

  let auditFetches = 0;
  page.on("request", (r) => {
    if (r.url().includes("/audit-log?")) auditFetches++;
  });
  const note = `hidden-tab check ${Date.now()}`;
  await api(page, "PATCH", `/ew-groups/${mode.ew_group_id}/modes/${mode.id}`, { notes: note });
  await page.evaluate(() => window.dispatchEvent(new Event("api:data-changed")));
  await page.waitForTimeout(800);
  expect(auditFetches).toBe(0);

  await page.getByRole("button", { name: "Audit", exact: true }).click();
  await expect.poll(() => auditFetches).toBeGreaterThan(0);
  await expect(page.getByRole("row", { name: /Updated Mode 'Search 1' Notes changed/ })).toBeVisible();
  await removeEmitter(page, emitter.id);
});

test("Batch edit marks the selected Modes test-derived", async ({ page }) => {
  const emitter = await makeEmitter(page, ["Search 1", "Search 2"]);
  await api(page, "POST", `/emitters/${emitter.id}/test-records`, {
    test_type: "simulation",
    title: "Range day 5",
    test_date: "2026-10-28",
    simulation_created_date: "2026-10-01",
    received_power_dbfs: -40,
    result: "partial",
  });
  await page.goto(`/emitters/${emitter.id}`);
  await page.getByLabel("Select all").check();
  await page.getByRole("button", { name: "Batch edit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Test-derived from Range day 5" }).selectOption("add");
  await expect(dialog.getByText("Test-derived — marking from 1 run")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply to 2 Modes" }).click();
  await expect(dialog).toBeHidden();
  const derived = async () =>
    (await api<{ derived_from_test_records: { title: string }[] }[]>(page, "GET", `/emitters/${emitter.id}/modes`)).map((m) =>
      m.derived_from_test_records.map((r) => r.title),
    );
  await expect.poll(derived).toEqual([["Range day 5"], ["Range day 5"]]);

  // And unmarked again: the run says both are linked, Remove takes the links off.
  await page.getByLabel("Select all").check();
  await page.getByRole("button", { name: "Batch edit" }).click();
  await expect(dialog.getByText("2 of 2 linked")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Test-derived from Range day 5" }).selectOption("remove");
  await dialog.getByRole("button", { name: "Apply to 2 Modes" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(derived).toEqual([[], []]);
  await removeEmitter(page, emitter.id);
});

test("Platform test: some Emitters transmitting, detection, a mix-up, verdicts", async ({ page }) => {
  // Three Emitters pinned; Alpha and Bravo transmit under the Strategy's dwells, Charlie doesn't.
  const made = [];
  for (const name of ["Alpha", "Bravo", "Charlie"]) {
    const e = await makeEmitter(page, [`${name} search`]);
    await api(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
    made.push({ ...e, short: name });
  }
  const platform = await api<{ id: string }>(page, "POST", "/platforms", { name: `PT ${Date.now()}` });
  const versions = await Promise.all(made.map((e) => api<{ id: string }[]>(page, "GET", `/emitters/${e.id}/versions`)));
  for (const [i, e] of made.entries()) {
    await api(page, "POST", `/platforms/${platform.id}/links`, { emitter_id: e.id, emitter_version_id: versions[i][0].id });
  }
  await api(page, "POST", `/platforms/${platform.id}/versions`, { change_summary: "pins" });
  const strategy = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: "Patrol", platform_id: platform.id });
  await api(page, "PATCH", `/dwell-strategies/${strategy.id}`, {
    dwells: [{ freq_mhz: 2900, dwell_time_ms: 100 }, { freq_mhz: 3000, dwell_time_ms: 150 }],
    save_version: true,
    change_summary: "dwells",
  });

  await page.goto(`/platforms/${platform.id}/tests/new`);
  // The reminder of Emitters being edited sits over the table's first column.
  await page.getByRole("button", { name: "Fold away" }).click({ timeout: 5000 }).catch(() => undefined);
  await page.getByLabel("Title").fill("Two on the air");
  await page.getByLabel(/Received Power/).fill("-40");
  await page.getByLabel("Dwell type").selectOption("strategy");
  const patrol = await page.getByLabel("Dwell Strategy").locator("option", { hasText: "Patrol" }).first().getAttribute("value");
  await page.getByLabel("Dwell Strategy").selectOption(patrol!);

  const row = (name: string) => page.locator("tr").filter({ has: page.getByRole("link", { name: new RegExp(name) }) });
  await row(made[2].name).getByRole("checkbox", { name: /in this run/ }).uncheck();
  for (const e of made.slice(0, 2)) await row(e.name).getByRole("textbox", { name: /simulation created/ }).fill("01.10.2026");
  await row(made[0].name).getByLabel(/detected$/).selectOption("yes");
  await row(made[0].name).getByLabel(/caught by dwell/).selectOption("2");
  await row(made[0].name).getByLabel(/time to detect/).fill("1.5");
  await row(made[1].name).getByLabel(/detected$/).selectOption("yes");
  await row(made[1].name).getByRole("checkbox", { name: "Itself" }).uncheck();
  await row(made[1].name).getByRole("button", { name: /reported as another Emitter/ }).click();
  await page.getByRole("menuitem", { name: new RegExp(made[0].name) }).click();
  await row(made[1].name).getByLabel(/reported as which Mode of/).selectOption("Alpha search");
  await expect(page.locator(".test-run-overall")).toContainText("2 of 3 pinned Emitters transmitting");
  await expect(row(made[1].name).getByLabel(/result$/)).toContainText("Worked out: Fail");

  await page.getByRole("button", { name: /Log Platform test \(2 Emitters\)/ }).click();
  await expect(page).toHaveURL(new RegExp(`/platforms/${platform.id}\\?tab=tests`));
  const [test] = await api<{ id: string; verdicts: { detection: string; mixup_count: number }; emitters: unknown[] }[]>(
    page,
    "GET",
    `/platforms/${platform.id}/tests`,
  );
  expect(test.emitters).toHaveLength(2);
  expect(test.verdicts).toMatchObject({ detection: "pass", mixup_count: 1 });

  await page.goto(`/platforms/${platform.id}/tests/${test.id}`);
  await expect(page.locator(".mixups-list")).toContainText(`${made[1].name} reported as ${made[0].name} — its ? as Alpha search`);
  await expect(page.getByText("Dwell 2 · 3000 MHz")).toBeVisible();
  for (const e of made) await removeEmitter(page, e.id);
});

test("Weekly update: pick what's on the slide, see it, download it as a 16:9 PNG", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Weekly update…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: /Current MDF progress/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Testing this week/ })).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: /Testing this week/ }).check();
  await dialog.getByLabel("Headline (optional)").fill("All on track.");
  const preview = dialog.locator(".weekly-preview img");
  await expect(preview).toBeVisible();
  // The preview is the slide itself: it carries what was picked and typed.
  await expect.poll(async () => decodeURIComponent((await preview.getAttribute("src")) ?? "")).toContain("All on track.");
  expect(decodeURIComponent((await preview.getAttribute("src")) ?? "")).toContain("Testing this week");
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download PNG" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Weekly progress \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\.png$/);
  const png = await (await download.createReadStream()).toArray();
  const bytes = Buffer.concat(png);
  // PNG header, then the size: 1920 × 1080.
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1920, 1080]);
});

test("Dwell planner: finds the cycle in step with a scan, one click breaks it; dwell times stay whole collects", async ({ page }) => {
  const name = `E2E Planner ${Date.now()}`;
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "Search", scan_min: 2, scan_max: 2 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search 1", pri_type: "fixed", line: FIXED_LINE });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Planner Platform ${Date.now()}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: "Planner", platform_ids: [p.id] });
  // A 1 s cycle against its 2 s scan: the same moments every time.
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, {
    bandwidth_mhz: 200,
    dwells: [
      { freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 },
      { freq_mhz: 5600, dwell_time_ms: 900, collect_time_ms: 50 },
    ],
    save_version: true,
  });

  await page.goto(`/dwells/strategies/${st.id}`);
  const planner = page.getByRole("region", { name: "Planner" });
  // A line for the Emitter, folded: its problem, its chance.
  const row = planner.getByRole("listitem", { name: `Emitter ${name}` });
  await expect(row).toContainText("1 synchronism");
  // Opened: the four steps — step ③ says it's in step with the scan.
  await row.getByRole("button", { name: new RegExp(name) }).click();
  await row.getByRole("button", { name: "Show Search 1's steps" }).click();
  await expect(row.getByRole("group", { name: "Mode Search 1" })).toContainText("in step");
  await planner.getByRole("button", { name: "Break the synchronism" }).click();
  await expect(planner.locator(".planner-message")).toContainText("check the dwells above, then save");
  await expect(row).not.toContainText("synchronism");
  // The change is one to three whole collects more on one dwell (whichever slides best against the scan) — unsaved, in the table.
  const times = [await page.getByLabel("Dwell 1 dwell time (ms)").inputValue(), await page.getByLabel("Dwell 2 dwell time (ms)").inputValue()];
  const total = times.map(Number).reduce((a, b) => a + b);
  expect([1050, 1100, 1150]).toContain(total);

  // A dwell time that isn't whole collects can't be saved until it's rounded.
  await page.getByLabel("Dwell 1 dwell time (ms)").fill("120");
  await expect(page.locator(".dwell-save-state")).toContainText("isn't a whole number of its 50 ms collects");
  await expect(page.getByRole("button", { name: /^Save as v/ })).toBeDisabled();
  await page.getByRole("button", { name: /Round it up/ }).click();
  await expect(page.getByLabel("Dwell 1 dwell time (ms)")).toHaveValue("150");
  await expect(page.getByRole("button", { name: /^Save as v/ })).toBeEnabled();
  await page.getByRole("button", { name: "Discard" }).click();
  await removeEmitter(page, e.id);
});

test("Dwell planner: builds the dwells for the Emitters chosen — a preview first, collects raised by whole multiples, dwells whole collects", async ({ page }) => {
  const name = `E2E Auto ${Date.now()}`;
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "Track", scan_min: 3, scan_max: 3 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search 1", pri_type: "fixed", line: FIXED_LINE });
  // A stagger with a 45 ms frame: more than half a 50 ms collect, so its band's collect is raised to 2 × 50 ms.
  const stagger = Object.fromEntries(Object.entries(FIXED_LINE).filter(([k]) => !k.startsWith("pri_") && !k.startsWith("jitter_")));
  await api(page, "POST", `/ew-groups/${g.id}/modes`, {
    source_id: s.id,
    name: "Stagger 30",
    pri_type: "stagger",
    line: { ...stagger, rf_min_mhz: 9000, rf_max_mhz: 9004, pri_stagger_values_us: Array.from({ length: 30 }, () => 1500), frame_time_delta_us: 0, pri_range_matching: false },
  });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Auto Platform ${Date.now()}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: "Auto", platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, { bandwidth_mhz: 20, dwells: [{ freq_mhz: 5600, dwell_time_ms: 100, collect_time_ms: 50 }], save_version: true });

  await page.goto(`/dwells/strategies/${st.id}`);
  const planner = page.getByRole("region", { name: "Planner" });
  await planner.getByRole("tab", { name: "Build automatically" }).click();
  await expect(planner.getByRole("checkbox", { name: new RegExp(name) })).toBeChecked();
  await planner.getByRole("button", { name: "Build the dwells" }).click();
  const box = planner.locator(".planner-auto-result");
  await expect(box).toContainText("Preview — nothing changes until you use it", { timeout: 60_000 });
  // Drawn: the search (every cycle tried, the best so far) and the cycle it built.
  await expect(box.getByRole("img", { name: /^The search: \d+ cycles tried/ })).toBeVisible();
  await expect(box.getByRole("img", { name: /^One cycle of / })).toBeVisible();
  // Why: the stagger's band has its collect raised, and says so.
  await expect(box).toContainText("collect 2 × 50 ms: Stagger 30 has a 45 ms frame");
  // Each Mode, now → built.
  await expect(box.getByRole("cell", { name: "Search 1", exact: true }).last()).toBeVisible();
  // …or every Mode, worst first, with its Emitter.
  await box.getByRole("button", { name: "By Mode" }).click();
  await expect(box.getByRole("row", { name: new RegExp(`Search 1 ${name}`) })).toBeVisible();
  await box.getByRole("button", { name: "By Emitter" }).click();
  // Nothing changed yet.
  await expect(page.getByLabel("Dwell 1 frequency (MHz)")).toHaveValue("5600");
  await planner.getByRole("button", { name: "Use these dwells" }).click();
  await expect(page.getByLabel("Dwell 1 frequency (MHz)")).not.toHaveValue("5600");
  // Every dwell a whole number of its collects: it can be saved as it is.
  await expect(page.getByRole("button", { name: /^Save as v/ })).toBeEnabled();
  await page.getByRole("button", { name: "Discard" }).click();
  await removeEmitter(page, e.id);
});

test("MDF test with a Dwell Strategy: logged with it, listed on the Strategy; the planner plays a Mode at its own scan", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E MFR ${n}`, illumination_time_ms: 30 });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "MFR", scan_min: 1, scan_max: 10 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  // Its own scan: back every 1–2 s; no illumination time it can work out, so the Emitter's.
  const scan = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/scans`, {
    name: "Horizon box",
    pattern: "other",
    params: { revisit_s: 1.5, revisit_s_delta: 0.5 },
  });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Horizon", pri_type: "fixed", line: FIXED_LINE, scan_id: scan.id });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E MFR Platform ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const pv = await api<{ id: string }>(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v1" });
  const strategy = `E2E Sweep ${n}`;
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: strategy, platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, {
    bandwidth_mhz: 200,
    dwells: [{ freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 }],
    save_version: true,
  });
  const mdf = await api<{ id: string }>(page, "POST", "/mdfs", { name: `E2E Fleet ${n}` });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p.id, platform_version_id: pv.id });
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v1" });

  // The planner: its scan's 1–2 s, and the Emitter's illumination time.
  await page.goto(`/dwells/strategies/${st.id}`);
  const em = page.getByRole("region", { name: "Planner" }).getByRole("listitem", { name: `Emitter E2E MFR ${n}` });
  await em.getByRole("button", { name: new RegExp(`E2E MFR ${n}`) }).click();
  await em.getByRole("button", { name: "Show Horizon's steps" }).click();
  const row = em.getByRole("group", { name: "Mode Horizon" });
  await expect(row).toContainText("Horizon box 1–2 s");
  await expect(row).toContainText("its Emitter's");

  // The MDF test, logged with the Strategy.
  await page.goto(`/mdfs/${mdf.id}?tab=tests`);
  await page.getByRole("button", { name: "+ Add test run" }).click();
  const form = page.locator("form.card");
  await form.getByPlaceholder("Title").fill("Sweep run");
  await form.getByLabel(/Simulation created/).fill("2026-11-20");
  await form.getByLabel(/Received power/i).fill("-40");
  const kind = form.locator("select").filter({ has: page.locator("option", { hasText: "Strategy…" }) });
  await kind.selectOption({ label: "Strategy…" });
  const pick = form.locator("select").filter({ has: page.locator("option", { hasText: strategy }) });
  await pick.selectOption({ label: (await pick.locator("option", { hasText: strategy }).innerText()).trim() });
  await page.getByRole("button", { name: "Log Test" }).click();
  await expect(page.getByRole("link", { name: strategy })).toBeVisible();

  // …and on the Strategy's page, back to the run.
  await page.goto(`/dwells/strategies/${st.id}`);
  await page.getByRole("button", { name: /^Used in/ }).click();
  await expect(page.getByRole("link", { name: "Sweep run" })).toBeVisible();
  await expect(page.getByText("· MDF test")).toBeVisible();
  await page.getByRole("link", { name: "Sweep run" }).click();
  await expect(page).toHaveURL(/tab=tests&testRecord=/);
  await removeEmitter(page, e.id);
});

test("Scans: one added with its pattern, worked out and drawn; an operational mode uses it, its Mode takes it, the planner too", async ({ page }) => {
  const n = Date.now();
  const name = `E2E Radar ${n}`;
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name, illumination_time_ms: 20 });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All", scan_min: 2, scan_max: 2 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search 1", pri_type: "fixed", line: FIXED_LINE });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  // A circular scan: 1.8° of a 10 s turn is 50 ms, worked out as it's typed, with its pictures.
  await page.getByRole("button", { name: "+ Add scan" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name").fill("Surveillance");
  await form.getByLabel("Scan pattern").selectOption("circular");
  await form.getByLabel("Rotation period", { exact: true }).fill("10");
  await form.getByLabel("Beamwidth, azimuth (°)").fill("1.8");
  await expect(form).toContainText("1.8° ÷ 360° × 10 s = 50 ms");
  await expect(form.getByRole("img", { name: "Circular pattern" })).toBeVisible();
  await expect(form.getByRole("img", { name: /over three revisits/ })).toBeVisible();
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.locator(".scans-table tr", { hasText: "Surveillance" })).toContainText("50 ms");

  const card = page.getByRole("region", { name: "Operational modes" });
  await card.getByRole("button", { name: "+ Add operational mode" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("Volume search");
  await add.getByLabel("Scan").selectOption({ label: "Surveillance (Circular)" });
  await add.getByRole("button", { name: "Add", exact: true }).click();
  // Made, it opens: its scan worked out.
  await expect(card.getByRole("region", { name: "Operational mode Volume search" })).toContainText("Surveillance · 50 ms, every 10 s");

  // Linked from the Mode's More options.
  await page.goto(`/emitters/${e.id}?tab=modes`);
  await page.getByRole("button", { name: "Actions for Search 1" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /More options/ }).click();
  await dialog.getByLabel("Operational mode").selectOption({ label: "Volume search (Surveillance)" });
  await expect(dialog).toContainText("Illumination time: 50 ms, from Surveillance");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();

  // Saved and pinned, the planner gives the Mode its scan's 50 ms.
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Radar Platform ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: `E2E OM ${n}`, platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, {
    bandwidth_mhz: 200,
    dwells: [{ freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 }],
    save_version: true,
  });
  await page.goto(`/dwells/strategies/${st.id}`);
  const em = page.getByRole("region", { name: "Planner" }).getByRole("listitem", { name: `Emitter ${name}` });
  await em.getByRole("button", { name: new RegExp(name) }).click();
  // Step ③: its beam on us 50 ms each scan, from its scan.
  await em.getByRole("button", { name: "Show Search 1's steps" }).click();
  const row = em.getByRole("group", { name: "Mode Search 1" });
  await expect(row).toContainText("its beam is on us 50 ms");
  await expect(row).toContainText("Surveillance");
  await removeEmitter(page, e.id);
});

test("Operational modes as a tree: TRACK holds Track 1 and 2, shows what they share, sets it on them, takes in a Mode", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Tree ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const url = `/emitters/${e.id}/operational-modes`;
  const scan = (name: string, params: Record<string, number>) =>
    api<{ id: string }>(page, "POST", `/emitters/${e.id}/scans`, { name, pattern: "esa", params });
  const dwell = await scan("Track dwell", { pulses: 16, revisit_s: 0.5 });
  await scan("Fast dwell", { dwell_ms: 2, revisit_s: 0.1 });
  const track = await api<{ id: string }>(page, "POST", url, { name: "TRACK", scan_id: dwell.id });
  const t1 = await api<{ id: string }>(page, "POST", url, { name: "Track 1", parent_id: track.id });
  const line = (pri: number) => ({ ...FIXED_LINE, rf_min_mhz: 9400, rf_max_mhz: 9450, pri_min_us: pri, pri_max_us: pri });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "T1", pri_type: "fixed", line: line(100), operational_mode_id: t1.id });
  const t2 = await api<{ id: string }>(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "T2", pri_type: "fixed", line: line(120) });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });

  const nav = card.getByRole("navigation", { name: "Operational modes list" });
  const detail = (path: string) => card.getByRole("region", { name: `Operational mode ${path}`, exact: true });

  // Track 2, added under TRACK from its menu — and opened.
  await nav.getByRole("button", { name: "TRACK", exact: true }).click();
  await card.getByRole("button", { name: "Actions for TRACK", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add under it…" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("Track 2");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add).toBeHidden();
  const track2 = detail("TRACK › Track 2");
  await expect(track2).toBeVisible();

  // T2 isn't in one yet: added to Track 2 from its "+ Add Mode".
  await track2.getByLabel("Add a Mode to Track 2").selectOption(t2.id);
  await expect(track2.getByRole("group", { name: "Modes in Track 2" })).toContainText("120");
  await expect(nav.locator(".opnav-row", { hasText: "Track 2" })).toContainText("1");
  await expect(track2).toContainText("Track dwell");
  await expect(track2).toContainText("(from TRACK)");

  // Set on both from TRACK: a new RF max.
  await nav.getByRole("button", { name: "TRACK", exact: true }).click();
  await card.getByRole("button", { name: "Actions for TRACK", exact: true }).click();
  await page.getByRole("menuitem", { name: /Set on its 2 Modes/ }).click();
  const set = page.getByRole("dialog");
  await set.getByLabel("RF max").fill("9460");
  await set.getByRole("button", { name: "Set 1 value" }).click();
  await expect(set).toBeHidden();
  await expect(detail("TRACK").locator(".opd-below")).toContainText("2 more in the ones under it");
  await nav.getByRole("button", { name: "Track 1", exact: true }).click();
  await expect(detail("TRACK › Track 1").getByRole("group", { name: "Modes in Track 1" })).toContainText("9400–9460");

  // TRACK's scan changed: Track 2 takes the new one.
  await nav.getByRole("button", { name: "TRACK", exact: true }).click();
  await card.getByRole("button", { name: "Actions for TRACK", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const edit = page.getByRole("dialog");
  // (Its one scan taken off, the other picked: an operational mode can use several.)
  await edit.getByRole("button", { name: "Remove Track dwell" }).click();
  await edit.getByLabel("Scan", { exact: true }).selectOption({ label: "Fast dwell (Electronic (ESA) dwell)" });
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await nav.getByRole("button", { name: "Track 2", exact: true }).click();
  await expect(track2).toContainText("Fast dwell · 2 ms, every 0.1 s");
  await expect(track2).toContainText("(from TRACK)");

  // Track 2 moved up, above Track 1.
  await card.getByRole("button", { name: "Actions for Track 2", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect(nav.locator(".opnav-name")).toHaveText(["TRACK", "Track 2", "Track 1", "Not in any"]);
  await removeEmitter(page, e.id);
});

test("A Mode in several operational modes: under each, also added, taken out of one; an operational mode with two scans", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Many ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const url = `/emitters/${e.id}/operational-modes`;
  await api(page, "POST", `/emitters/${e.id}/scans`, { name: "Rotate", pattern: "circular", params: { period_s: 10 } });
  await api(page, "POST", `/emitters/${e.id}/scans`, { name: "Sector", pattern: "sector_bi", params: { sector_deg: 90, sweep_s: 2 } });
  const search = await api<{ id: string }>(page, "POST", url, { name: "SEARCH" });
  const track = await api<{ id: string }>(page, "POST", url, { name: "TRACK" });
  await api<{ id: string }>(page, "POST", url, { name: "ACQ" });
  const line = { ...FIXED_LINE, rf_min_mhz: 9400, rf_max_mhz: 9450, pri_min_us: 100, pri_max_us: 100 };
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "M1", pri_type: "fixed", line, operational_mode_ids: [search.id, track.id] });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });

  const nav = card.getByRole("navigation", { name: "Operational modes list" });
  const detail = (path: string) => card.getByRole("region", { name: `Operational mode ${path}`, exact: true });

  // In both: in SEARCH, with a small "+1" (where else, on hover).
  await nav.getByRole("button", { name: "SEARCH", exact: true }).click();
  const m1 = detail("SEARCH").locator("tr.opd-row", { hasText: "M1" });
  await expect(m1.locator(".op-also")).toHaveText("+1");
  await expect(m1.locator(".op-also")).toHaveAttribute("title", "Also in TRACK");
  // A click shows the rest of it.
  await m1.getByRole("button", { name: "▸ M1", exact: true }).click();
  await expect(detail("SEARCH").locator(".opd-more")).toContainText("Also in");

  // Also added to ACQ in the Matrix: one click; the others kept.
  await card.getByRole("button", { name: "Matrix", exact: true }).click();
  await card.getByRole("button", { name: "Add M1 to ACQ" }).click();
  await expect(card.getByRole("button", { name: "Take M1 out of ACQ" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "Take M1 out of SEARCH" })).toBeVisible();

  // Taken out of SEARCH only.
  await card.getByRole("button", { name: "Navigator", exact: true }).click();
  await detail("SEARCH").getByRole("button", { name: "Take M1 out of SEARCH" }).click();
  await expect(detail("SEARCH")).toContainText("No Modes in it yet");
  await nav.getByRole("button", { name: "TRACK", exact: true }).click();
  await expect(detail("TRACK").locator("tr.opd-row .op-also")).toHaveAttribute("title", "Also in ACQ");

  // Dragged onto SEARCH in the list: in it again, the others kept.
  await detail("TRACK").locator("tr.opd-row", { hasText: "M1" }).dragTo(nav.locator(".opnav-row", { hasText: "SEARCH" }));
  await expect(nav.locator(".opnav-row", { hasText: "SEARCH" }).locator(".opnav-count")).toHaveText("1");
  await expect(detail("TRACK").locator("tr.opd-row .op-also")).toHaveText("+2");

  // SEARCH given two scans: both shown, and the hint says the planner counts the worst.
  await nav.getByRole("button", { name: "SEARCH", exact: true }).click();
  await card.getByRole("button", { name: "Actions for SEARCH", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Scan", { exact: true }).selectOption({ label: "Rotate (Circular)" });
  await edit.getByLabel("Add another scan").selectOption({ label: "Sector (Sector, both ways)" });
  await expect(edit).toContainText("counts the worst");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(detail("SEARCH").getByRole("group", { name: "Scan and emission" })).toContainText(/Rotate .* \/ Sector/);
  await removeEmitter(page, e.id);
});

test("Linked plan parameters: a value picked from another plan, changed in all, named once", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Params ${n}` });
  const url = `/emitters/${e.id}/operational-modes`;
  await api(page, "POST", url, { name: "ALPHA", plan: { pri: [{ min: 100 }] } });
  await api(page, "POST", url, { name: "BRAVO" });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });
  const nav = card.getByRole("navigation", { name: "Operational modes list" });

  // BRAVO takes ALPHA's 100 µs in one pick: linked (🔗).
  await nav.getByRole("button", { name: "BRAVO", exact: true }).click();
  const bravo = card.getByRole("region", { name: "Operational mode BRAVO" });
  await bravo.getByLabel("Add PRI from other plans to BRAVO").selectOption({ label: "100 µs — ALPHA" });
  await expect(bravo.locator(".opd-chip", { hasText: "100 µs" }).locator(".opd-link")).toHaveText("🔗1");

  // ALPHA's changed to 105 µs, "in all": BRAVO's too.
  await nav.getByRole("button", { name: "ALPHA", exact: true }).click();
  await card.getByRole("button", { name: "Edit…" }).click();
  const edit = page.getByRole("dialog");
  await expect(edit.locator(".plan-link")).toContainText("BRAVO");
  await edit.getByLabel("PRI 1 min").fill("105");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit.getByRole("alertdialog", { name: "Linked values changed" })).toContainText("100 µs → 105 µs");
  await edit.getByRole("button", { name: "Change in all" }).click();
  await expect(edit).toBeHidden();
  await nav.getByRole("button", { name: "BRAVO", exact: true }).click();
  await expect(bravo.locator(".opd-chip", { hasText: "105 µs" })).toBeVisible();

  // Named once in the list of parameters: the name shows in both; picked, both light up.
  const params = card.getByRole("region", { name: "Plan parameters" });
  await params.getByRole("button", { name: "Name 105 µs" }).click();
  const rename = page.getByRole("dialog");
  await rename.getByRole("textbox").fill("Trk-PRI");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(rename).toBeHidden();
  await expect(bravo.locator(".opd-chip", { hasText: "105 µs" })).toContainText("Trk-PRI");
  await params.getByRole("button", { name: /Trk-PRI/ }).click();
  await expect(nav.locator(".opnav-row.lit")).toHaveCount(2);

  // Changed in BRAVO only: its own now — ALPHA keeps 105 µs.
  await card.getByRole("button", { name: "Edit…" }).click();
  await edit.getByLabel("PRI 1 min").fill("110");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await edit.getByRole("button", { name: "Only here" }).click();
  await expect(edit).toBeHidden();
  await expect(bravo.locator(".opd-chip", { hasText: "110 µs" })).toBeVisible();
  await nav.getByRole("button", { name: "ALPHA", exact: true }).click();
  await expect(card.getByRole("region", { name: "Operational mode ALPHA" }).locator(".opd-chip", { hasText: "105 µs" })).toBeVisible();
  await removeEmitter(page, e.id);
});

test("Auto-add: the Modes matching each operational mode's plan, previewed with what still misses one, then added", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Auto ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const url = `/emitters/${e.id}/operational-modes`;
  const track = await api<{ id: string }>(page, "POST", url, { name: "TRACK", plan: { rf: [{ min: 9400, max: 9450 }], pw: [{ min: 1 }] } });
  await api(page, "POST", url, { name: "Track 1", parent_id: track.id, plan: { pri: [{ min: 100 }] } });
  await api(page, "POST", url, { name: "Track 2", parent_id: track.id, plan: { pri: [{ min: 120 }, { min: 150 }] } });
  const line = (pri: number) => ({ ...FIXED_LINE, rf_min_mhz: 9400, rf_max_mhz: 9450, pw_min_us: 1, pw_max_us: 1, pri_min_us: pri, pri_max_us: pri, jitter_max_us: 0 });
  for (const [name, pri] of [["A", 100], ["B", 120], ["X", 500]] as const)
    await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name, pri_type: "fixed", line: line(pri) });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });
  await card.getByRole("button", { name: "Auto-add matching Modes…" }).click();
  const dialog = page.getByRole("dialog");
  // A to Track 1, B to Track 2 — chosen; X matches only TRACK's RF and PW: suggested, not chosen.
  await expect(dialog.getByLabel("Add A to TRACK › Track 1")).toBeChecked();
  await expect(dialog.getByLabel("Add B to TRACK › Track 2")).toBeChecked();
  await expect(dialog.getByLabel("Add X to TRACK", { exact: true })).not.toBeChecked();
  // What would still miss one: Track 2's 150 µs.
  const missing = dialog.getByRole("region", { name: "Still missing a Mode" });
  await expect(missing).toContainText("TRACK › Track 2");
  await expect(missing).toContainText("1 of 2 combinations without a Mode");
  await missing.getByRole("button", { name: /TRACK › Track 2/ }).click();
  await expect(missing).toContainText("PRI 150 µs");
  // Unticking A: Track 1 misses one too.
  await dialog.getByLabel("Add A to TRACK › Track 1").uncheck();
  await expect(missing).toContainText("TRACK › Track 1");
  await dialog.getByLabel("Add A to TRACK › Track 1").check();
  await dialog.getByRole("button", { name: "Add 2 links (2 Modes)" }).click();
  await expect(dialog).toBeHidden();
  const nav = card.getByRole("navigation", { name: "Operational modes list" });
  await expect(nav.locator(".opnav-row", { hasText: "Track 1" }).locator(".opnav-count")).toHaveText("1");
  await nav.getByRole("button", { name: "Track 2", exact: true }).click();
  await expect(card.getByRole("group", { name: "Modes in Track 2" })).toContainText("B");
  // What's still missing, in Track 2: its 150 µs.
  await expect(card.getByRole("group", { name: "Missing a Mode" })).toContainText("PRI 150 µs");
  await expect(card).toContainText("Plan: 4 combinations across 3 operational modes — 1 not covered by a Mode");
  await removeEmitter(page, e.id);
});

test("Plan: an operational mode's planned values, what its Modes don't cover, the missing ones made, a comment", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Plan ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const track = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/operational-modes`, { name: "TRACK" });
  const line = { ...FIXED_LINE, rf_min_mhz: 9400, rf_max_mhz: 9450, pri_min_us: 100, pri_max_us: 100, pw_min_us: 1, pw_max_us: 1 };
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "T1", pri_type: "fixed", line, operational_mode_id: track.id });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });

  // Plan it: RF 9400–9450, a dwell & switch of 100 and 120 µs, PW 1 µs.
  await card.getByRole("button", { name: "Actions for TRACK", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Edit/ }).click();
  const edit = page.getByRole("dialog");
  await edit.getByRole("button", { name: "+ RF value" }).click();
  await edit.getByLabel("RF 1 min").fill("9400");
  await edit.getByLabel("RF 1 max").fill("9450");
  await edit.getByLabel("PRI as").selectOption("dwell");
  for (const [i, pri] of [[1, "100"], [2, "120"]] as const) {
    await edit.getByRole("button", { name: "+ PRI value" }).click();
    await edit.getByLabel(`PRI ${i} min`).fill(pri);
  }
  await edit.getByLabel("PRI 1 dwell", { exact: true }).fill("64");
  await edit.getByLabel("PRI 2 note").fill("Seen once — confirm");
  await edit.getByRole("button", { name: "+ PW value" }).click();
  await edit.getByLabel("PW 1 min").fill("1");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();

  // 120 µs isn't covered by a Mode: flagged.
  await expect(card).toContainText("Plan: 2 combinations across 1 operational mode — 1 not covered by a Mode");
  await expect(card.locator(".opd-chip.warn")).toContainText("120 µs");
  await expect(card.getByRole("group", { name: "Missing a Mode" })).toContainText("PRI 120 µs");

  // Set on its Modes: from the plan, the one missing is made.
  await card.getByRole("button", { name: "Actions for TRACK", exact: true }).click();
  await page.getByRole("menuitem", { name: /Set on its/ }).click();
  const set = page.getByRole("dialog");
  await set.getByRole("button", { name: "Fill in from its plan" }).click();
  await set.getByLabel("EW Group").selectOption({ label: "All" });
  await set.getByLabel("Source").selectOption({ label: "S" });
  await set.getByRole("button", { name: "Create 1 Mode" }).click();
  await expect(set).toBeHidden();
  await expect(card).toContainText("all covered");

  // A question on TRACK, resolved.
  await card.getByRole("button", { name: /^Comments on TRACK/ }).click();
  const thread = page.getByRole("dialog");
  await thread.getByLabel("New comment").fill("Is 120 µs real?");
  await thread.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(thread).toContainText("Is 120 µs real?");
  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(thread).toContainText("Resolved");
  await removeEmitter(page, e.id);
});

test("Operational modes navigator: a Mode in none dragged into one; what's open is remembered", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Boxes ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const url = `/emitters/${e.id}/operational-modes`;
  const track = await api<{ id: string }>(page, "POST", url, { name: "TRACK" });
  await api(page, "POST", url, { name: "Track 1", parent_id: track.id });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Loose", pri_type: "fixed", line: FIXED_LINE });

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });
  const nav = card.getByRole("navigation", { name: "Operational modes list" });
  await nav.getByRole("button", { name: "Not in any", exact: true }).click();
  const none = card.getByRole("region", { name: "Not in any operational mode" });
  await expect(none).toContainText("Loose");
  // Dragged onto Track 1 in the list: in it.
  await none.locator("tr", { hasText: "Loose" }).dragTo(nav.locator(".opnav-row", { hasText: "Track 1" }));
  await expect(none).toContainText("Every Mode is in an operational mode");
  await expect(nav.locator(".opnav-row", { hasText: "TRACK" }).first().locator(".opnav-count")).toHaveText("1");
  // Which one is open, and the view, are remembered.
  await nav.getByRole("button", { name: "Track 1", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("region", { name: "Operational mode TRACK › Track 1" })).toContainText("Loose");
  await removeEmitter(page, e.id);
});

test("Plan staggers and PW paired with PRI, matched as the sensor does: steps from any step; with range matching, the frame time alone; a Stagger Mode made", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Stagger ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const burst = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/operational-modes`, { name: "BURST" });
  const line = { ...FIXED_LINE, rf_min_mhz: 9600, rf_max_mhz: 9650, pw_min_us: 1, pw_max_us: 2 };
  const stagger = Object.fromEntries(Object.entries(line).filter(([k]) => !k.startsWith("pri_") && !k.startsWith("jitter_")));
  const b1 = await api<{ id: string }>(page, "POST", `/ew-groups/${g.id}/modes`, {
    source_id: s.id, name: "B1", pri_type: "stagger", operational_mode_id: burst.id,
    line: { ...stagger, pri_range_matching: false, pri_stagger_values_us: [400, 500, 300], frame_time_delta_us: 2 },
  });  // prettier-ignore

  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });
  await card.getByRole("navigation", { name: "Operational modes list" }).getByRole("button", { name: "BURST", exact: true }).click();

  // Plan a stagger with a PW per step, in the editor.
  await card.getByRole("button", { name: "Actions for BURST", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Edit/ }).click();
  const edit = page.getByRole("dialog");
  await edit.getByRole("button", { name: "+ RF value" }).click();
  await edit.getByLabel("RF 1 min").fill("9600");
  await edit.getByLabel("RF 1 max").fill("9650");
  await edit.getByLabel("PRI as").selectOption("stagger");
  await edit.getByLabel("PW goes with each PRI (pulse to pulse)").check();
  for (const [i, steps, pws] of [[1, "300/400/500", "1/2/1"], [2, "250/350", "1/1"]] as const) {
    await edit.getByRole("button", { name: "+ stagger" }).click();
    await edit.getByLabel(`Stagger ${i} steps`).fill(steps);
    await edit.getByLabel(`Stagger ${i} PW per step`).fill(pws);
  }
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();

  // B1, without range matching, is matched by its steps: 400/500/300 is 300/400/500 started from
  // another step (a train repeats) — covered; 250/350 isn't.
  const row = card.getByRole("group", { name: "Plan" });
  await expect(row.locator(".opd-chip.ok", { hasText: "300/400/500" })).toBeVisible();
  await expect(row.locator(".opd-chip.warn")).toHaveCount(1);
  // With range matching on, by its frame time alone: other steps (600/600) with the same frame
  // time (1200 ± 2 µs) cover 300/400/500 (1200 µs) — and still not 250/350 (600 µs).
  await api(page, "PATCH", `/ew-groups/${g.id}/modes/${b1.id}`, {
    pri_type: "stagger",
    line: { ...stagger, pri_range_matching: true, pri_stagger_values_us: [600, 600], frame_time_delta_us: 2 },
  });
  await page.reload();
  const row2 = page.getByRole("region", { name: "Operational modes" }).getByRole("group", { name: "Plan" });
  const byFrame = row2.locator(".opd-chip.ok", { hasText: "300/400/500" });
  await expect(byFrame).toBeVisible();
  await expect(byFrame).toHaveAttribute("title", /by its frame time — B1/);
  await expect(row2.locator(".opd-chip.warn")).toHaveCount(1);

  // The other stagger, made as a Stagger Mode from the plan.
  const card2 = page.getByRole("region", { name: "Operational modes" });
  await card2.getByRole("button", { name: "Actions for BURST", exact: true }).click();
  await page.getByRole("menuitem", { name: /Set on its/ }).click();
  const set = page.getByRole("dialog");
  await set.getByRole("button", { name: "Fill in from its plan" }).click();
  await set.getByLabel("EW Group").selectOption({ label: "All" });
  await set.getByLabel("Source").selectOption({ label: "S" });
  await set.getByRole("button", { name: "Create 1 Mode" }).click();
  await expect(set).toBeHidden();
  const modes = await api<{ name: string; pri_type: string; line: { pri_stagger_values_us: number[] } }[]>(page, "GET", `/ew-groups/${g.id}/modes`);
  const made = modes.find((m) => m.name === "BURST 1")!;
  expect([made.pri_type, made.line.pri_stagger_values_us]).toEqual(["stagger", [250, 350]]);
  await removeEmitter(page, e.id);
});

test("Pulse groups and timelines: a Mode in groups drawn, an operational mode's timeline drawn, the planner's timeline per Mode", async ({ page }) => {
  const n = Date.now();
  const name = `E2E Burst ${n}`;
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "All", scan_min: 1, scan_max: 1 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  const a = await api<{ id: string }>(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "PRF A", pri_type: "fixed", line: FIXED_LINE });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "PRF B", pri_type: "fixed", line: FIXED_LINE });

  // A Mode's pulse groups, from More options: drawn under its line.
  await page.goto(`/emitters/${e.id}?tab=modes`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  await page.getByRole("button", { name: "Actions for PRF B" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "The Mode's pulse train" })).toBeVisible();
  await dialog.getByRole("button", { name: /More options/ }).click();
  await dialog.getByLabel("Pulses in a group").fill("8");
  await dialog.getByLabel("Then off (ms)").fill("5");
  await expect(dialog).toContainText("groups of 8, off 5 ms");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();

  // An operational mode's timeline: PRF A for 8 pulses, then off 2 ms.
  await page.goto(`/emitters/${e.id}?tab=operational`);
  const card = page.getByRole("region", { name: "Operational modes" });
  await card.getByRole("button", { name: "+ Add operational mode" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("TRACK");
  // The timeline sits folded under RF · PRI · PW.
  await add.getByText("Timeline, on/off periods and description").click();
  await add.getByRole("button", { name: "+ Pulse group" }).click();
  await add.getByLabel("Step 1 Mode").selectOption({ label: "PRF A" });
  await add.getByLabel("Step 1 pulses").fill("8");
  await add.getByRole("button", { name: "+ Off time" }).click();
  await add.getByLabel("Step 2 ms").fill("2");
  await expect(add.getByRole("img", { name: "The operational mode's timeline" })).toBeVisible();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add).toBeHidden();
  await expect(card.getByRole("region", { name: "Operational mode TRACK" })).toContainText("timeline of 2 steps");
  const op = (await api<{ id: string; name: string }[]>(page, "GET", `/emitters/${e.id}/operational-modes`))[0];
  await api(page, "PATCH", `/ew-groups/${g.id}/modes/${a.id}`, { operational_mode_id: op.id });

  // The planner: PRF A in TRACK's timeline; its timeline against the cycle opens under it.
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Burst Platform ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: `E2E Burst ${n}`, platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, { bandwidth_mhz: 200, dwells: [{ freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 }], save_version: true });
  await page.goto(`/dwells/strategies/${st.id}`);
  const planner = page.getByRole("region", { name: "Planner" });
  await planner.locator(".pb-head").first().click();
  const emitter = planner.locator(".pb-emitter").first();
  await emitter.getByRole("button", { name: "Show PRF A's steps" }).click();
  const row = planner.getByRole("group", { name: "Mode PRF A" });
  await expect(row).toContainText("in TRACK's timeline");
  // What its POI means, how to raise it, and its scan against our cycle — opened from the Mode, drawn on its Emitter, played:
  // both dials, the timeline, the 72 starting moments round the dial.
  await row.getByRole("button", { name: "Show PRF A's POI explained" }).click();
  const scan = emitter.locator(".pb-emitter-scan");
  await expect(scan).toContainText("In plain words");
  await expect(scan.locator(".poi-words")).toContainText(/POI \d+%/);
  await expect(scan.locator(".poi-words")).toContainText("PRF A");
  await expect(page.getByRole("img", { name: "PRF A against the dwell cycle over time" })).toBeVisible();
  await expect(scan.getByRole("img", { name: /Our dwell cycle going round/ })).toBeVisible();
  await expect(scan.locator(".scan-tick")).toHaveCount(72);
  // The probability of intercept over time, up to the playhead, and its value in the time allowed.
  await expect(scan.getByRole("img", { name: /^Probability of intercept over time: .* by 10 s$/ })).toBeVisible();
  await expect(scan.locator(".scan-live")).toContainText("POI");
  await scan.getByRole("button", { name: /Pause|Play/ }).click();
  await scan.getByRole("slider", { name: "Play position" }).fill("0");
  await expect(scan.locator(".scan-live")).toContainText("Intercepts");
  await emitter.getByRole("button", { name: "Show PRF B's steps" }).click();
  await expect(planner.getByRole("group", { name: "Mode PRF B" })).toContainText("in pulse groups");
  await removeEmitter(page, e.id);
});

test("Signal behaviour: a hopping, sliding, chirped Mode drawn and saved; an EW Group's ERP — none of it exported", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Agile ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "Track", scan_min: 1, scan_max: 2 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Track hop", pri_type: "fixed", line: FIXED_LINE });
  const before = await exportXml(page, e.id);

  await page.goto(`/emitters/${e.id}?tab=modes`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  await page.getByRole("button", { name: "Actions for Track hop" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Signal behaviour/ }).click();
  await dialog.getByLabel("RF behaviour").selectOption("hopping");
  await dialog.getByLabel("Channels (MHz)").fill("2950, 3000, 3050");
  await dialog.getByLabel("Hop length").fill("8");
  await dialog.getByLabel("PRI behaviour").selectOption("sliding");
  await dialog.getByLabel("PRI period (ms)").fill("10");
  await dialog.getByLabel("Intra-pulse modulation").selectOption("lfm");
  await dialog.getByLabel("Chirp bandwidth (MHz)").fill("5");
  await expect(dialog.getByRole("img", { name: /RF over time — hopping/ })).toBeVisible();
  await expect(dialog.getByRole("img", { name: /linear chirp over 5 MHz/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  const [mode] = await api<{ signal: { rf: { kind: string }; modulation: { bandwidth_mhz: number } } }[]>(page, "GET", `/ew-groups/${g.id}/modes`);
  expect([mode.signal.rf.kind, mode.signal.modulation.bandwidth_mhz]).toEqual(["hopping", 5]);

  // ERP on the EW Group.
  await api(page, "PATCH", `/emitters/${e.id}/ew-groups/${g.id}`, { erp_min_dbm: 70, erp_max_dbm: 85 });
  await page.goto(`/emitters/${e.id}?tab=setup`);
  await expect(page.locator("tr", { hasText: "Track" }).first()).toContainText("70–85");

  // The export is byte for byte what it was.
  expect(await exportXml(page, e.id)).toBe(before);
  await removeEmitter(page, e.id);
});

test("MDF summary: the change log in counts, sentences and by Platform, parts left out, the release notes downloaded as laid out", async ({ page }) => {
  const n = Date.now();
  const mk = async (name: string) => {
    const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
    const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "G" });
    const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
    await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search", pri_type: "fixed", line: FIXED_LINE });
    const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
    return { e, v };
  };
  const one = await mk(`E2E Log A ${n}`);
  const two = await mk(`E2E Log B ${n}`);
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Log Ship ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: one.e.id, emitter_version_id: one.v.id });
  const pv1 = await api<{ id: string }>(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v1" });
  const mdf = await api<{ id: string }>(page, "POST", "/mdfs", { name: `E2E Log MDF ${n}` });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p.id, platform_version_id: pv1.id });
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v1" });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: two.e.id, emitter_version_id: two.v.id });
  await api(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v2" });
  await api(page, "POST", `/mdfs/${mdf.id}/links/repin-latest`);
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v2" });

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  await page.goto(`/mdfs/${mdf.id}?tab=plan`);
  await page.getByRole("button", { name: /Summarize/ }).click();
  const panel = page.locator("section.mdf-summary");
  await panel.getByLabel("From").selectOption("1");
  // A table, each row's change a coloured badge.
  const added = panel.locator(".change-notes tr.change-row.added");
  await expect(added).toContainText(`E2E Log B ${n}`);
  await expect(added.locator(".change-badge.added")).toHaveText(/Added/);

  await panel.getByLabel("Change notes detail").selectOption("counts");
  await expect(panel.locator(".change-notes thead")).toContainText("Emitters");
  await expect(added).toContainText("1");
  await panel.getByLabel("Change notes detail").selectOption("sentences");
  await expect(panel.getByText(`This release adds the Emitter E2E Log B ${n}.`)).toBeVisible();
  await panel.getByLabel("Change notes grouping").selectOption("platform");
  await expect(panel.getByText(`On E2E Log Ship ${n}: 1 Emitter added (E2E Log B ${n}).`)).toBeVisible();

  // The contents: Emitter versions only in full detail.
  await expect(panel.getByText(/Contents of v2/)).toBeVisible();
  await expect(panel.locator(".mdf-summary-contents")).not.toContainText("Emitter version");
  await panel.getByLabel("Contents table").uncheck();
  await expect(panel.getByText(/Contents of v2/)).toBeHidden();
  await expect(panel.getByRole("heading", { name: "Release notes" })).toBeVisible();

  // Remembered in this browser.
  await page.reload();
  await page.getByRole("button", { name: /Summarize/ }).click();
  await expect(panel.getByLabel("Change notes detail")).toHaveValue("sentences");
  await expect(panel.getByLabel("Contents table")).not.toBeChecked();

  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download release notes (.docx)" }).click();
  expect((await download).suggestedFilename()).toMatch(/release notes v2\.docx$/);

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  await removeEmitter(page, one.e.id);
  await removeEmitter(page, two.e.id);
});

test("Release notes preview: the document as a page, Platforms and Emitters tables with the columns picked, downloaded as shown", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Preview Radar ${n}`, designation: `PV-${n % 1000}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "G" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search", pri_type: "fixed", line: FIXED_LINE });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Preview Ship ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const pv = await api<{ id: string }>(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v1" });
  const mdf = await api<{ id: string }>(page, "POST", "/mdfs", { name: `E2E Preview MDF ${n}` });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p.id, platform_version_id: pv.id });
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v1" });

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  // From the Plan tab.
  await page.goto(`/mdfs/${mdf.id}?tab=plan`);
  await page.getByRole("link", { name: "Preview release notes" }).click();
  await expect(page).toHaveURL(new RegExp(`/mdfs/${mdf.id}/release-notes`));
  const doc = page.getByRole("article", { name: "Release notes preview" });
  await expect(doc).toContainText(`E2E Preview MDF ${n} — release notes v1`);

  const options = page.getByRole("complementary", { name: "How the release notes read" });
  await options.getByLabel("Emitters table").check();
  await expect(doc.getByRole("heading", { name: "Emitters in v1" })).toBeVisible();
  const table = doc.locator("table").filter({ hasText: "Designation" });
  await expect(table).toContainText(`PV-${n % 1000}`);
  // A column added and one taken away.
  const columns = options.locator("fieldset", { hasText: "Emitters columns" });
  await columns.getByLabel("Platforms").check();
  await columns.getByLabel("Version").uncheck();
  await expect(table.locator("thead")).toContainText("Platforms");
  await expect(table.locator("thead")).not.toContainText("Version");
  await expect(table).toContainText(`E2E Preview Ship ${n}`);
  // Only what changed: from the start, everything is added.
  await options.getByLabel("From").selectOption("start");
  await options.getByLabel("Only those added or updated").check();
  await expect(doc.getByRole("heading", { name: "Emitters added or updated in v1" })).toBeVisible();
  await expect(table.locator("tbody tr").first()).toHaveAttribute("data-mark", "added");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download (.docx)" }).click();
  expect((await download).suggestedFilename()).toBe(`E2E Preview MDF ${n} release notes v1.docx`);

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  await removeEmitter(page, e.id);
});

test("Progress note: goals, the log and Emitter progress; as slides saved as PNG; without the MDF version; an unsaved pin flagged like an Emitter's edits", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Progress Radar ${n}` });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "G" });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: "Search", pri_type: "fixed", line: FIXED_LINE });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Progress Ship ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const pv = await api<{ id: string }>(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v1" });
  const mdf = await api<{ id: string }>(page, "POST", "/mdfs", { name: `E2E Progress MDF ${n}` });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p.id, platform_version_id: pv.id });
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v1" });
  const goal = await api<{ id: string }>(page, "POST", `/mdfs/${mdf.id}/goals`, { text: "Radar characterised" });
  await api(page, "POST", `/mdfs/${mdf.id}/goals`, { text: "SIM tests passed" });
  await api(page, "PATCH", `/mdfs/${mdf.id}/goals/${goal.id}`, { done: true });
  await api(page, "POST", `/mdfs/${mdf.id}/log`, { kind: "progress", body: "Ship pinned" });

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  await page.goto(`/mdfs/${mdf.id}?tab=plan`);
  await page.getByRole("link", { name: "Progress note" }).click();
  await expect(page.getByRole("heading", { name: "Progress note — preview" })).toBeVisible();
  const doc = page.getByRole("article", { name: "Release notes preview" });
  await expect(doc).toContainText(`E2E Progress MDF ${n} — progress note`);
  await expect(doc).toContainText("1 of 2 done");
  await expect(doc.locator("table").filter({ hasText: "Goal" })).toContainText("Radar characterised");
  await expect(doc).toContainText("Ship pinned");
  await expect(doc.locator("table").filter({ hasText: "Progress" }).last()).toContainText(`E2E Progress Ship ${n}`);
  await expect(doc).toContainText("Of v1");
  // Without the MDF's version numbers.
  await page.getByRole("complementary", { name: "How the release notes read" }).getByLabel("MDF version numbers").uncheck();
  await expect(doc).not.toContainText("Of v1");
  await expect(doc).toContainText("As saved");

  // As slides: the first is the title; each saves as a PNG.
  await page.getByRole("button", { name: "Slides", exact: true }).click();
  const first = page.getByRole("figure", { name: "Slide 1" });
  await expect(first).toContainText(`E2E Progress MDF ${n} — progress note`);
  await expect(page.getByRole("figure", { name: "Slide 2" })).toContainText("Goals");
  const download = page.waitForEvent("download");
  await first.getByRole("button", { name: "Save PNG" }).click();
  expect((await download).suggestedFilename()).toMatch(/progress note .* slide 1\.png$/);

  // Back on the MDF: a pin not in a saved version is flagged beside Save version, and listed.
  const p2 = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Progress Boat ${n}` });
  const p2v = await api<{ id: string }>(page, "POST", `/platforms/${p2.id}/versions`, { change_summary: "v1" });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p2.id, platform_version_id: p2v.id });
  await page.goto(`/mdfs/${mdf.id}`);
  const chip = page.getByRole("button", { name: /Not saved · 1 change since v1/ });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.getByRole("region", { name: "Changes not saved" })).toContainText(`E2E Progress Boat ${n}`);

  await page.evaluate(() => localStorage.removeItem("mdf-summary-layout"));
  await removeEmitter(page, e.id);
});

test("Operational mode: a jittered PRI (µs and %), not checked against the Modes; how RF changes; the long form scrolls with Save in reach. Discard on an MDF", async ({ page }) => {
  const n = Date.now();
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Jitter ${n}` });
  await api(page, "POST", `/emitters/${e.id}/operational-modes`, { name: "SEARCH" });
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto(`/emitters/${e.id}?tab=operational`);
  const start = page.getByRole("button", { name: /Start editing/ });
  if (await start.isVisible()) await start.click();
  const card = page.getByRole("region", { name: "Operational modes" });
  await card.getByRole("button", { name: "Actions for SEARCH", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Edit/ }).click();
  const edit = page.getByRole("dialog");
  await edit.getByRole("button", { name: "+ RF value" }).click();
  await edit.getByLabel("RF 1 min").fill("9400");
  await edit.getByLabel("RF 1 max").fill("9500");
  await edit.getByLabel("RF changes").selectOption("pulse");
  await edit.getByLabel("PRI as").selectOption("jittered");
  await edit.getByRole("button", { name: "+ jittered PRI" }).click();
  await edit.getByLabel("Jittered PRI 1 min").fill("990");
  await edit.getByLabel("Jittered PRI 1 max").fill("1010");
  await edit.getByLabel("Jittered PRI 1 jitter 1 min").fill("2");
  await edit.getByLabel("Jittered PRI 1 jitter 1 max").fill("5");
  await edit.getByRole("button", { name: "+ jitter range" }).click();
  await edit.getByLabel("Jittered PRI 1 jitter 2 min").fill("1");
  await edit.getByLabel("Jittered PRI 1 jitter 2 unit").selectOption("percent");
  await edit.getByLabel("Check against the Modes").uncheck();
  for (const i of [1, 2, 3, 4]) {
    await edit.getByRole("button", { name: "+ PW value" }).click();
    await edit.getByLabel(`PW ${i} min`).fill(String(i));
  }
  // Taller than the window: it scrolls inside, and Save stays in view.
  expect(await edit.evaluate((d) => d.scrollHeight > d.clientHeight)).toBe(true);
  await expect(edit.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(card.locator(".opd-line", { hasText: "PRI" })).toContainText("990–1010 µs, jitter 2–5 µs / 1 %");
  await expect(card).toContainText("(not checked)");
  const rf = card.locator(".opd-line", { hasText: "RF" }).first();
  await expect(rf).toContainText("9400–9500 MHz");
  await expect(rf).toContainText("pulse to pulse, at random");

  // Discard on an MDF: a pin not saved, put back.
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Discard Ship ${n}` });
  const pv = await api<{ id: string }>(page, "POST", `/platforms/${p.id}/versions`, { change_summary: "v1" });
  const mdf = await api<{ id: string }>(page, "POST", "/mdfs", { name: `E2E Discard MDF ${n}` });
  await api(page, "POST", `/mdfs/${mdf.id}/versions`, { change_summary: "v1" });
  await api(page, "POST", `/mdfs/${mdf.id}/links`, { platform_id: p.id, platform_version_id: pv.id });
  await page.goto(`/mdfs/${mdf.id}`);
  await expect(page.getByRole("button", { name: /Not saved · 1 change since v1/ })).toBeVisible();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("button", { name: /Not saved/ })).toBeHidden();
  expect(await api<unknown[]>(page, "GET", `/mdfs/${mdf.id}/links`)).toEqual([]);
  await removeEmitter(page, e.id);
});

test("Planner by Emitter: one with many Modes opens to its result in plain words and ways to raise it; its Modes wait behind their problems, 25 at a time", async ({ page }) => {
  const n = Date.now();
  const name = `E2E Many ${n}`;
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
  const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "G", scan_min: 2, scan_max: 2 });
  const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
  // 30 Modes: 20 the dwell reaches, 10 it doesn't.
  for (let i = 0; i < 30; i++)
    await api(page, "POST", `/ew-groups/${g.id}/modes`, {
      source_id: s.id,
      name: `Many ${i}`,
      pri_type: "fixed",
      line: { ...FIXED_LINE, rf_min_mhz: i < 20 ? 3000 : 9000 + i, rf_max_mhz: i < 20 ? 3000 : 9000 + i },
    });
  const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Many Platform ${n}` });
  await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: `E2E Many ${n}`, platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, { bandwidth_mhz: 200, dwells: [{ freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 }], save_version: true });
  await page.goto(`/dwells/strategies/${st.id}`);
  const planner = page.getByRole("region", { name: "Planner" });
  await expect(planner).toContainText("1 Emitter, 30 Modes");
  const em = planner.getByRole("listitem", { name: `Emitter ${name}` });
  await expect(em.locator(".pb-head")).toContainText("of 30 Modes at 90%+");
  await em.locator(".pb-head").click();
  // Its result first: in plain words, and changes tried on all its Modes.
  await expect(em).toContainText("In plain words");
  await expect(em.locator(".pb-words")).toContainText("no dwell reaches");
  await expect(em.locator(".pb-raise")).toContainText(/Add a dwell for its RF no dwell reaches|Add \d+ dwells for its RF no dwell reaches/, { timeout: 30000 });
  await expect(em.locator(".pb-raise")).toContainText("of 30 Modes at 90%+");
  // No Mode listed until one of its problems is picked.
  await expect(em.locator(".pb-row")).toHaveCount(0);
  await em.getByRole("group", { name: `${name}'s Modes` }).getByRole("button", { name: "10 not reached" }).click();
  await expect(em.locator(".pb-row")).toHaveCount(10);
  // A search lists the Modes that match, under their Emitter.
  await planner.getByLabel("Find an Emitter or Mode").fill("Many 1");
  await expect(em).toContainText("of its 30 Modes match");
  await removeEmitter(page, e.id);
});

test("Planner priorities: set for the strategy, the legend says what each needs, saved on the strategy; the Emitters by priority; where the cycle goes by band", async ({ page }) => {
  const n = Date.now();
  const make = async (name: string, prio: number | null, rf: number) => {
    const e = await api<{ id: string }>(page, "POST", "/emitters", { name });
    const g = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/ew-groups`, { name: "G", threat_priority: prio, scan_min: 2, scan_max: 2 });
    const s = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/sources`, { name: "S", source_date: "2026-01-01" });
    await api(page, "POST", `/ew-groups/${g.id}/modes`, { source_id: s.id, name: `${name} M`, pri_type: "fixed", line: { ...FIXED_LINE, rf_min_mhz: rf, rf_max_mhz: rf } });
    const v = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/versions`, { change_summary: "v1" });
    return { ...e, v };
  };
  const hi = await make(`E2E Prio Hi ${n}`, 30, 9400);
  const lo = await make(`E2E Prio Lo ${n}`, 70, 3000);
  const p = await api<{ id: string }>(page, "POST", "/platforms", { name: `E2E Prio Platform ${n}` });
  for (const e of [hi, lo]) await api(page, "POST", `/platforms/${p.id}/links`, { emitter_id: e.id, emitter_version_id: e.v.id });
  const st = await api<{ id: string }>(page, "POST", "/dwell-strategies", { name: `E2E Prio ${n}`, platform_ids: [p.id] });
  await api(page, "PATCH", `/dwell-strategies/${st.id}`, {
    bandwidth_mhz: 200,
    dwells: [
      { freq_mhz: 3000, dwell_time_ms: 400, collect_time_ms: 50 },
      { freq_mhz: 9400, dwell_time_ms: 50, collect_time_ms: 50 },
    ],
    save_version: true,
  });
  await page.goto(`/dwells/strategies/${st.id}`);
  const planner = page.getByRole("region", { name: "Planner" });
  await planner.getByRole("tab", { name: /Priorities/ }).click();
  // All equal to start with: one row, the planner's own time allowed.
  await expect(planner.getByRole("region", { name: "What each priority needs" })).toContainText("All");
  await planner.getByLabel(/Set for this strategy/).check();
  // The legend: the priority each row covers, a track within, the POI needed.
  const legend = planner.getByRole("region", { name: "What each priority needs" });
  await expect(legend).toContainText("80–100");
  await expect(legend).toContainText("10–29");
  // The higher library priority is the other one's; set this one above it, here.
  await planner.getByLabel(`E2E Prio Hi ${n}'s priority here`).fill("95");
  await planner.getByRole("button", { name: "Save priorities" }).click();
  await expect(planner).toContainText("Priorities saved.");
  const saved = await api<{ priorities: { by: string; manual: Record<string, number> } }>(page, "GET", `/dwell-strategies/${st.id}`);
  expect(saved.priorities.by).toBe("manual");
  expect(saved.priorities.manual[hi.id]).toBe(95);
  // Kept: after a reload too, and the summary says how it's judged.
  await page.reload();
  await expect(planner).toContainText("Prioritised by set for this strategy");
  // The Emitters: highest priority first, each with its priority.
  await planner.getByRole("tab", { name: /Emitters/ }).click();
  const first = planner.getByRole("listitem").first();
  await expect(first).toContainText(`E2E Prio Hi ${n}`);
  await expect(first.locator(".pb-prio")).toHaveText("95");
  // Where the cycle goes: each band's share and the highest priority it serves.
  await planner.getByRole("tab", { name: /Bands/ }).click();
  const bands = planner.locator(".planner-bands-table");
  await expect(bands.locator("tbody tr").first()).toContainText("9300–9500 MHz");
  await expect(bands.locator("tbody tr").first()).toContainText("95");
  await expect(bands).toContainText("89%");
  for (const e of [hi, lo]) await removeEmitter(page, e.id);
});

test("Sensor: a profile's values with their source; a characterization test tallied, its 90% point put in the profile; an operational mode as the sensor will see it, and across the library", async ({ page }) => {
  const n = Date.now();
  const profile = await api<{ id: string }>(page, "POST", "/sensor/profiles", {
    name: `E2E Sensor ${n}`,
    is_default: true,
    values: { pri_tol_us: { value: 1, source: "estimate" }, min_pulses: { value: 6, source: "documented" } },
  });
  const e = await api<{ id: string }>(page, "POST", "/emitters", { name: `E2E Sensor Radar ${n}` });
  const op = await api<{ id: string }>(page, "POST", `/emitters/${e.id}/operational-modes`, {
    name: "TRACK",
    plan: { rf: [{ min: 9400 }], pw: [{ min: 1 }], pri_stagger: [{ steps: [100, 102, 140] }] },
  });

  // The profile: a value and its source changed, saved.
  await page.goto(`/sensor?tab=profiles&profile=${profile.id}`);
  const card = page.getByRole("region", { name: `Profile E2E Sensor ${n}` });
  await card.getByLabel("PRI tolerance (µs)").fill("1.5");
  await card.getByLabel("PRI tolerance source").first().selectOption("documented");
  await card.getByRole("button", { name: "Save profile" }).click();
  await expect(card).toContainText("Saved.");

  // A test: stagger step gap, its defaults; tallied; its 90% point read off and put in the profile.
  await page.getByRole("tab", { name: /Tests/ }).click();
  await page.getByLabel("Kind of test").selectOption("stagger_gap");
  await page.getByRole("button", { name: "+ Test" }).click();
  const t = page.getByRole("region", { name: /^Test Stagger step gap/ });
  await expect(t).toContainText("Download the 60 cases (CSV)");
  const right = [0, 1, 4, 8, 10, 10];
  for (let i = 0; i < 6; i++) {
    await t.getByLabel(`Step ${i + 1} tried`).fill("10");
    await t.getByLabel(`Step ${i + 1} right`).fill(String(right[i]));
  }
  await expect(t.getByRole("img", { name: /Share right against gap between two stagger steps: 90% from 4 µs/ })).toBeVisible();
  await t.getByRole("button", { name: "Save test" }).click();
  await expect(t).toContainText("Saved.");
  await t.getByRole("button", { name: `Put in E2E Sensor ${n}` }).click();
  await expect(t).toContainText(`PRI tolerance set to 4 µs in E2E Sensor ${n}`);
  const saved = await api<{ values: Record<string, { value: number; source: string; test_id: string | null }> }>(page, "GET", "/sensor/profiles").then(
    (ps) => (ps as unknown as { id: string; values: Record<string, { value: number; source: string; test_id: string | null }> }[]).find((p) => p.id === profile.id)!,
  );
  expect(saved.values.pri_tol_us).toMatchObject({ value: 4, source: "measured" });
  expect(saved.values.pri_tol_us.test_id).toBeTruthy();

  // The operational mode as the sensor will see it: 100 and 102 µs read as one.
  await page.goto(`/emitters/${e.id}?tab=operational&op=${op.id}`);
  const seen = page.getByRole("group", { name: "As the sensor will see it" });
  await expect(seen).toContainText("stagger 101 / 101 / 140 µs");
  await expect(seen).toContainText("steps 100 and 102 µs are 2 µs apart — within the 4 µs PRI tolerance");
  await expect(seen).toContainText("No Mode under it covers what the sensor will report");

  // Across the library: it's among the merged.
  await page.goto(`/sensor?tab=library&profile=${profile.id}`);
  await page.getByLabel("Find an Emitter or operational mode").fill(`E2E Sensor Radar ${n}`);
  await expect(page.locator(".sensor-lib-row")).toHaveCount(1);
  await expect(page.locator(".sensor-lib-row")).toContainText("Merged");

  const tests = await api<{ id: string; profile_id: string | null }[]>(page, "GET", "/sensor/tests");
  for (const x of tests.filter((x) => x.profile_id === profile.id)) await api(page, "DELETE", `/sensor/tests/${x.id}`);
  await api(page, "DELETE", `/sensor/profiles/${profile.id}`);
  await removeEmitter(page, e.id);
});

test("Import JSON: comments found anywhere and linked — general ones on the Emitter, a parameter's on its Source; corrections to the AI chat on the Emitter", async ({ page }) => {
  const emitter = await makeEmitter(page);
  const file = {
    file: "comments-e2e.xml",
    notation: "E2E",
    "general-comments": "Naval fire control.",
    parametric_sets: [
      {
        set_id: "E2E-COMMENTS",
        date_last_updated: "10-06-2015 17:19:28 GMT",
        "pw-comments": "PW given as pulse duration.",
        groups: [
          { type: "independent", kind: "rf", values: [{ sub_kind: "rf-typical", value: { min: "9000", max: "9100" } }, { sub_kind: "rf-comments", value: "Agile within the band." }] },
          { type: "sequence", name: "Train", steps: [{ "step-num": "1", "pri-value": { min: "800", max: "800" } }, { "step-num": "2", "pri-value": { min: "900", max: "900" } }] },
        ],
      },
    ],
  };
  await page.goto(`/emitters/${emitter.id}?tab=setup`);
  await page.getByRole("button", { name: "More ways to add Sources" }).click();
  await page.getByRole("menuitem", { name: "Import JSON…" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Select JSON file" }).click();
  await (await chooser).setFiles({ name: "e2e.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  const preview = page.getByLabel("What the import would make");
  await expect(preview).toContainText("3 comments found: 1 general — notes on the Emitter; 2 about parameters");
  await expect(preview).toContainText("Naval fire control.");
  await expect(page.getByRole("row", { name: /E2E-COMMENTS/ })).toContainText("2 comments");
  await page.getByRole("button", { name: "Show what E2E-COMMENTS has" }).click();
  await expect(preview).toContainText("Agile within the band.");
  await page.getByRole("button", { name: "Import 1 Source" }).click();
  await expect(page.getByRole("button", { name: "E2E-COMMENTS", exact: true })).toBeVisible();
  const sources = await api<{ id: string; name: string }[]>(page, "GET", `/emitters/${emitter.id}/sources`);
  const src = sources.find((s) => s.name === "E2E-COMMENTS")!;
  const notes = await api<{ body: string; parameter: string | null; imported_from: string | null }[]>(page, "GET", `/emitters/${emitter.id}/sources/${src.id}/notes`);
  expect(notes.map((n) => [n.parameter, n.body]).sort()).toEqual([["pw", "PW given as pulse duration."], ["rf", "Agile within the band."]]);
  expect(notes.every((n) => n.imported_from === "comments-e2e.xml")).toBe(true);
  const general = await api<{ body: string }[]>(page, "GET", `/emitters/${emitter.id}/notes`);
  expect(general.map((n) => n.body)).toContain("Naval fire control.");

  // Corrections to the AI chat, on the Emitter: added, changed, removed.
  const card = page.getByRole("region", { name: "Corrections to the AI chat" });
  await card.getByLabel("New correction").fill("In these Sources pd-value is the PW.");
  await card.getByRole("button", { name: "+ Correction" }).click();
  await expect(card).toContainText("In these Sources pd-value is the PW.");
  await card.getByRole("button", { name: "Change" }).click();
  await card.getByLabel("Correction", { exact: true }).fill("pd-value is the PW.");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card).toContainText("pd-value is the PW.");
  page.once("dialog", (d) => void d.accept());
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card).toContainText("None yet");
  await removeEmitter(page, emitter.id);
});

test("Emitter synopsis tab: says what it would read, and that no language model is set up", async ({ page }) => {
  const emitter = await makeEmitter(page);
  await page.goto(`/emitters/${emitter.id}?tab=synopsis`);
  const head = page.getByRole("region", { name: "About the synopsis" });
  await expect(head.getByRole("heading", { name: "Synopsis" })).toBeVisible();
  await expect(head).toContainText("every Source with its values, sequences and comments");
  await expect(head).toContainText("No language model is set up");
  await expect(page.getByText("No synopsis yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Write synopsis/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Modes", exact: false }).first().click();
  await page.getByRole("button", { name: "Synopsis", exact: true }).click();
  await expect(head).toBeVisible();
  await removeEmitter(page, emitter.id);
});
