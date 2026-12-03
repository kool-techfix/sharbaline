import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import {
  E2E_LOCAL_CHOICE_PATIENT,
  E2E_LOCAL_DRAFT_PATIENT,
  E2E_PASSWORD,
  E2E_TOTP_SECRET,
  E2E_USERS,
  openAccountMenu,
} from "./fixtures";

/*
 * Encrypted local drafts (D-013, D-041; scope §5 M3: "kill the browser mid-note, the draft is
 * restored"). The doctor types while the server can't be reached; the typing is kept encrypted
 * on the computer, survives the browser closing, and comes back when the page reopens with the
 * server up. Signing out wipes it. A persistent profile stands in for the workstation's disk.
 */

const nameOf = (patient: { surname: string; firstName: string }) => `${patient.surname}, ${patient.firstName}`;
const name = nameOf(E2E_LOCAL_DRAFT_PATIENT);
const DB_NAME = "hms-local-drafts";
const LOCAL_SAVED = "Saved on this computer. It will be sent when the server is back.";

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const totp = () =>
  new TOTP({ secret: Secret.fromBase32(E2E_TOTP_SECRET), digits: 6, period: 30, algorithm: "SHA1" }).generate();

async function launch(profile: string, baseURL: string): Promise<{ context: BrowserContext; page: Page }> {
  const channel = test.info().project.use.channel;
  const context = await chromium.launchPersistentContext(profile, {
    baseURL,
    viewport: { width: 1366, height: 768 },
    ...(channel ? { channel } : {}),
  });
  return { context, page: context.pages()[0] ?? (await context.newPage()) };
}

/** The server stops answering: server actions (POST) and the health check fail at the network. */
async function cutServer(page: Page) {
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.method() === "POST" || request.url().includes("/api/health")) return route.abort("connectionrefused");
    return route.continue();
  });
}

/** Back on the patient page; unlock first if the server locked the idle session meanwhile. */
async function reopen(page: Page, url: string) {
  await page.goto(url);
  const heading = page.getByRole("heading", { name, level: 1 });
  const lock = page.getByRole("heading", { name: "Screen locked" });
  await expect(heading.or(lock)).toBeVisible({ timeout: 15_000 });
  if (await lock.isVisible()) {
    await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(heading).toBeVisible({ timeout: 15_000 });
  }
}

test("typing while the server is unreachable survives the browser closing, and sign-out wipes it", async ({ baseURL }) => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(path.join(tmpdir(), "hms-e2e-profile-"));
  try {
    let { context, page } = await launch(profile, baseURL!);

    await page.goto("/login");
    await page.getByLabel("Staff ID or email").fill(E2E_USERS.doctorOffline.staffId);
    await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByLabel("Verification code").fill(totp());
    await expect(page).toHaveURL(/\/doctor$/, { timeout: 15_000 });
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Patients" }).click();
    const box = page.getByRole("searchbox", { name: "Find a patient" });
    await box.fill(E2E_LOCAL_DRAFT_PATIENT.surname);
    await box.press("Enter");
    await page.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    const patientUrl = page.url();

    // Online: the draft reaches the server as usual.
    await page.getByLabel("Presenting complaint (optional)").fill("Cough for two weeks");
    await expect(page.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });

    // The server goes away mid-note: the typing is kept on this computer instead.
    await cutServer(page);
    await page.getByLabel("Examination (optional)").fill("Crackles at the right base");
    await expect(page.getByText(LOCAL_SAVED)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Server unreachable").first()).toBeVisible();
    await expectNoAxeViolations(page);

    // What's on disk is encrypted: only opaque ids are readable.
    const raw = await page.evaluate(async (dbName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const entries = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const req = db.transaction("drafts").objectStore("drafts").getAll();
        req.onsuccess = () => resolve(req.result as Record<string, unknown>[]);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return entries.map((entry) => ({
        keys: Object.keys(entry).sort(),
        text: new TextDecoder().decode(entry.data as Uint8Array),
      }));
    }, DB_NAME);
    expect(raw).toHaveLength(1);
    expect(raw[0]!.keys).toEqual(["data", "expiresAt", "iv", "slot", "userId"]);
    expect(raw[0]!.text).not.toContain("Crackles");

    // The browser closes with the note unsent.
    await context.close();

    // Reopened with the server back: the typing is restored, and sent as the draft.
    ({ context, page } = await launch(profile, baseURL!));
    await reopen(page, patientUrl);
    await expect(page.getByText("Restored typing that was saved on this computer", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Examination (optional)")).toHaveValue("Crackles at the right base");
    await expect(page.getByLabel("Presenting complaint (optional)")).toHaveValue("Cough for two weeks");
    await expect(page.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });
    await expectNoAxeViolations(page);

    // Unsent again, then signing out: warned first, and the local store is wiped.
    await cutServer(page);
    await page.getByLabel("Plan (optional)").fill("Chest X-ray");
    await expect(page.getByText(LOCAL_SAVED)).toBeVisible({ timeout: 10_000 });
    await openAccountMenu(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByText("Some of your typing on this computer hasn't reached the server.", { exact: false })).toBeFocused();
    await expectNoAxeViolations(page);
    // Signing out needs the server: it says so, and the doctor tries again once it's back.
    await page.getByRole("button", { name: "Sign out and lose it" }).click();
    await expect(page.getByText("Couldn't sign out: the server can't be reached.", { exact: false })).toBeVisible();
    await page.unroute("**/*");
    await page.getByRole("button", { name: "Sign out and lose it" }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    const databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
    expect(databases).not.toContain(DB_NAME);

    await context.close();
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("a local copy typed on an older draft is offered, not applied silently", async ({ page }) => {
  test.setTimeout(120_000);
  const choiceName = nameOf(E2E_LOCAL_CHOICE_PATIENT);
  await page.goto("/login");
  await page.getByLabel("Staff ID or email").fill(E2E_USERS.doctorLocalChoice.staffId);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Verification code").fill(totp());
  await expect(page).toHaveURL(/\/doctor$/, { timeout: 15_000 });
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Patients" }).click();
  const box = page.getByRole("searchbox", { name: "Find a patient" });
  await box.fill(E2E_LOCAL_CHOICE_PATIENT.surname);
  await box.press("Enter");
  await page.getByRole("link", { name: choiceName }).click();
  await expect(page.getByRole("heading", { name: choiceName, level: 1 })).toBeVisible();
  const url = page.url();
  await page.getByLabel("Presenting complaint (optional)").fill("Headache since Monday");
  await expect(page.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });

  // This tab loses the server; another tab on the same computer still has it and saves more.
  await cutServer(page);
  const other = await page.context().newPage();
  await other.goto(url);
  await other.getByLabel("Plan (optional)").fill("Review in one week");
  await expect(other.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });
  await other.close();

  // The first tab types on top of the draft it last saw: kept on this computer only.
  await page.getByLabel("Examination (optional)").fill("Neck stiff on flexion");
  await expect(page.getByText(LOCAL_SAVED)).toBeVisible({ timeout: 10_000 });
  // Leave while the server is still cut, so the editor's last-chance save on leaving fails as it
  // would for real. page.close() would let that save through: Playwright stops routing a closing page.
  await page.goto("about:blank");
  await page.close();

  // Reopened: the server's draft moved on, so the doctor is asked which text to keep.
  const reopened = await page.context().newPage();
  await reopened.goto(url);
  await expect(reopened.getByText("This computer has typing that never reached the server")).toBeVisible();
  await expect(reopened.getByLabel("Plan (optional)")).toHaveValue("Review in one week");
  await expect(reopened.getByLabel("Examination (optional)")).toHaveValue("");
  await expectNoAxeViolations(reopened);

  await reopened.getByRole("button", { name: "Use the text from this computer" }).click();
  await expect(reopened.getByText("This computer has typing that never reached the server")).toHaveCount(0);
  await expect(reopened.getByText("Restored typing that was saved on this computer", { exact: false })).toBeVisible();
  await expect(reopened.getByLabel("Examination (optional)")).toHaveValue("Neck stiff on flexion");
  await expect(reopened.getByLabel("Plan (optional)")).toHaveValue("");
  await expect(reopened.getByText(/^Draft saved at \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 });
  await expectNoAxeViolations(reopened);

  // It's now the server's draft, so a reload shows it with nothing left to offer.
  await reopened.reload();
  await expect(reopened.getByLabel("Examination (optional)")).toHaveValue("Neck stiff on flexion");
  await expect(reopened.getByText("This computer has typing that never reached the server")).toHaveCount(0);
});
