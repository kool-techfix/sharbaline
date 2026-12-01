import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import { E2E_CONFLICT_PATIENT, E2E_DOCTOR_PATIENT, E2E_PASSWORD, E2E_TOTP_SECRET, E2E_USERS } from "./fixtures";

/*
 * Doctor (scope §5 M3, D-037, D-040): see a patient the nurse sent on, write the note (the draft
 * survives a reload), save it as a version, close the visit and add an addendum from the
 * history. Two doctors saving at once keep both versions and see them side by side. Patients
 * are synthetic, seeded by scripts/e2e/server.ts.
 */

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const nameOf = (patient: { surname: string; firstName: string }) => `${patient.surname}, ${patient.firstName}`;

const totp = () =>
  new TOTP({ secret: Secret.fromBase32(E2E_TOTP_SECRET), digits: 6, period: 30, algorithm: "SHA1" }).generate();

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function signInDoctor(page: Page, staffId: string) {
  await page.goto("/login");
  await page.getByLabel("Staff ID or email").fill(staffId);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Verification code").fill(totp());
  await expect(page).toHaveURL(/\/doctor$/, { timeout: 15_000 });
}

test("a doctor sees a patient from the queue, writes and saves the note, closes the visit and adds an addendum", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const name = nameOf(E2E_DOCTOR_PATIENT);
  await signInDoctor(page, E2E_USERS.doctorConsult.staffId);

  // Today's queue: the nurse has sent this patient on.
  await expect(page.getByRole("heading", { name: "Today's queue", level: 2 })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row.getByText("Waiting for doctor")).toBeVisible();
  await expectNoAxeViolations(page);
  await row.getByRole("button", { name: `See patient ${name}` }).click();

  await expect(page).toHaveURL(new RegExp(`/doctor/patients/${UUID}$`));
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("With doctor", { exact: true })).toBeVisible();
  await expect(page.getByText(`Doctor: ${E2E_USERS.doctorConsult.displayName}`)).toBeVisible();
  // The nurse's vitals, read only: doctors don't record or correct them.
  const vitals = page.getByRole("table", { name: "Vitals recorded on this visit, newest first" });
  await expect(vitals.getByText("38.4 °C")).toBeVisible();
  await expect(vitals.getByRole("link", { name: /^Correct/ })).toHaveCount(0);
  await expectNoAxeViolations(page);

  // A blank note can't be saved; the message sits by the first box, and focus goes there.
  const complaint = page.getByLabel("Presenting complaint (optional)");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Write something in at least one part of the note.")).toBeVisible();
  await expect(complaint).toBeFocused();

  // Typing autosaves a draft, which survives a reload.
  await complaint.fill("Fever and headache for three days");
  await page.getByLabel("Diagnosis (optional)").fill("Suspected malaria");
  await expect(page.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });
  await page.reload();
  await expect(complaint).toHaveValue("Fever and headache for three days");
  await expect(page.getByLabel("Diagnosis (optional)")).toHaveValue("Suspected malaria");
  await expectNoAxeViolations(page);

  // Saving makes version 1, part of the record; the draft is gone.
  await page.getByLabel("Plan (optional)").fill("Malaria test, paracetamol");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Note saved. It's now part of the patient's record.")).toBeVisible();
  const versions = page.getByRole("region", { name: "Note versions" });
  await expect(versions.getByText(new RegExp(`^Version 1 · ${E2E_USERS.doctorConsult.displayName} · `))).toBeVisible();
  await expect(complaint).toHaveValue("Fever and headache for three days");
  await expect(page.getByRole("button", { name: "Discard draft" })).toHaveCount(0);
  await expectNoAxeViolations(page);

  // Close the visit, confirmed on the page, with the keyboard.
  await page.getByRole("button", { name: "Close visit" }).click();
  await expect(page.getByRole("heading", { name: "Close this visit?" })).toBeFocused();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Yes, close visit" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Visit closed. The patient is marked as done in today's queue.")).toBeVisible();
  await expect(page.getByText("No visit is open for this patient.", { exact: false })).toBeVisible();

  // The visit is now in the history, expandable, with a link to its notes.
  const history = page.getByRole("region", { name: "Earlier visits" });
  await history.getByText("Suspected malaria").click();
  await expect(history.getByText("Fever and headache for three days")).toBeVisible();
  await expect(history.getByText("Temp 38.4 °C", { exact: false })).toBeVisible();
  await expectNoAxeViolations(page);
  await history.getByRole("link", { name: /^Open the notes from / }).click();

  // A late addendum on the closed visit is a new version; version 1 stays.
  await expect(page).toHaveURL(new RegExp(`/doctor/patients/${UUID}/visits/${UUID}$`));
  await expect(page.getByRole("heading", { name: /^Visit on / })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Add to the note" })).toBeVisible();
  await page.getByLabel("Plan (optional)").fill("Malaria test, paracetamol. Result positive: start ACT.");
  await page.getByRole("button", { name: "Save addendum" }).click();
  await expect(page.getByText("Note saved. It's now part of the patient's record.")).toBeVisible();
  const visitVersions = page.getByRole("region", { name: "Note versions" });
  await expect(visitVersions.getByRole("listitem")).toHaveCount(2);
  await expect(visitVersions.getByText(/^Version 2 · /)).toBeVisible();
  await expectNoAxeViolations(page);

  // Back on the queue, the patient has been seen.
  await page.goto("/doctor");
  await expect(page.getByRole("row").filter({ hasText: name }).getByText("Seen", { exact: true })).toBeVisible();
});

async function openConflictPatient(browser: Browser, staffId: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signInDoctor(page, staffId);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Patients" }).click();
  const box = page.getByRole("searchbox", { name: "Find a patient" });
  await box.fill(E2E_CONFLICT_PATIENT.surname);
  await box.press("Enter");
  await page.getByRole("link", { name: nameOf(E2E_CONFLICT_PATIENT) }).click();
  await expect(page.getByRole("heading", { name: nameOf(E2E_CONFLICT_PATIENT), level: 1 })).toBeVisible();
  return { context, page };
}

test("two doctors saving at once keep both versions, shown side by side until combined", async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await openConflictPatient(browser, E2E_USERS.doctorConflictA.staffId);
  const b = await openConflictPatient(browser, E2E_USERS.doctorConflictB.staffId);

  // The nurse opened the visit: a doctor can take it over.
  await expect(a.page.getByRole("button", { name: "Take over this visit" })).toBeVisible();

  // Both start from an empty note. A saves first.
  await a.page.getByLabel("Examination (optional)").fill("Chest clear");
  await a.page.getByRole("button", { name: "Save note" }).click();
  await expect(a.page.getByText("Note saved. It's now part of the patient's record.")).toBeVisible();

  // B saves from the same starting point: kept, and flagged.
  await b.page.getByLabel("Examination (optional)").fill("Mild wheeze on the left");
  await b.page.getByRole("button", { name: "Save note" }).click();
  await expect(
    b.page.getByText("Note saved, but someone else saved a version at the same time. Both are kept: compare them below."),
  ).toBeVisible();
  const compare = b.page.getByRole("table", { name: "Version 1 beside version 2, part by part" });
  await expect(compare.getByText("Chest clear")).toBeVisible();
  await expect(compare.getByText("Mild wheeze on the left")).toBeVisible();
  await expect(compare.getByText("Different")).toBeVisible();
  await expectNoAxeViolations(b.page);

  // B combines them and saves from the newest version: that resolves it.
  await b.page.getByLabel("Examination (optional)").fill("Chest clear on the right; mild wheeze on the left");
  await b.page.getByRole("button", { name: "Save note" }).click();
  await expect(b.page.getByText("Note saved. It's now part of the patient's record.")).toBeVisible();
  await expect(b.page.getByRole("heading", { name: "Two versions were saved at the same time" })).toHaveCount(0);
  await expect(b.page.getByRole("region", { name: "Note versions" }).getByRole("listitem")).toHaveCount(3);

  // A sees the combined note once the page reloads.
  await a.page.reload();
  await expect(a.page.getByLabel("Examination (optional)")).toHaveValue("Chest clear on the right; mild wheeze on the left");

  await a.context.close();
  await b.context.close();
});

test("only doctors reach the doctor screens", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Staff ID or email").fill(E2E_USERS.nurseKeyboard.staffId);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/nurse$/, { timeout: 15_000 });
  for (const path of [
    "/doctor",
    "/doctor/patients",
    "/doctor/patients/00000000-0000-7000-8000-000000000000",
    "/doctor/patients/00000000-0000-7000-8000-000000000000/visits/00000000-0000-7000-8000-000000000000",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/nurse$/);
  }
});
