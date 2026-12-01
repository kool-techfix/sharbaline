import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD, E2E_USERS, openAccountMenu } from "./fixtures";

async function signIn(page: Page, staffId: string) {
  await page.goto("/login");
  await page.getByLabel("Staff ID or email").fill(staffId);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe("role navigation and switching (D-026, D-039)", () => {
  test("a multi-role user switches role with the keyboard, and pages follow the active role", async ({ page }) => {
    const user = E2E_USERS.nurseAndLab;
    await signIn(page, user.staffId);
    await expect(page).toHaveURL(/\/nurse$/, { timeout: 15_000 });

    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Queue" })).toHaveAttribute("aria-current", "page");
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations).toEqual(
      [],
    );

    // Role switching lives in the account menu.
    await openAccountMenu(page);
    await expect(page.getByText("Working as Nurse")).toBeVisible();
    const switchButton = page.getByRole("button", { name: "Switch to Lab" });
    await switchButton.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/lab$/);
    await openAccountMenu(page);
    await expect(page.getByText("Working as Lab")).toBeVisible();

    // The old role's page now sends the user to the active role's home (server-side check).
    await page.goto("/nurse");
    await expect(page).toHaveURL(/\/lab$/);

    await openAccountMenu(page);
    await page.getByRole("button", { name: "Switch to Nurse" }).click();
    await expect(page).toHaveURL(/\/nurse$/);
  });

  test("a single-role user sees no role switcher", async ({ page }) => {
    await signIn(page, E2E_USERS.frontDesk.staffId);
    await expect(page).toHaveURL(/\/front-desk$/, { timeout: 15_000 });
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await openAccountMenu(page);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Switch to/ })).toHaveCount(0);
  });
});

test.describe("account menu (D-039)", () => {
  test("opens and closes with the keyboard, and focus returns to its button", async ({ page }) => {
    await signIn(page, E2E_USERS.nurseAndLab.staffId);
    await expect(page).toHaveURL(/\/nurse$/, { timeout: 15_000 });

    const button = page.getByRole("button", { name: /Account menu$/ });
    const account = page.getByRole("link", { name: "My account" });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(account).toBeHidden();

    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(account).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations).toEqual(
      [],
    );

    // The panel follows the button, so Tab moves into it.
    await page.keyboard.press("Tab");
    await expect(account).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();
    await expect(account).toBeHidden();

    // Tabbing out of the menu closes it.
    await page.keyboard.press("Enter");
    await expect(account).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(button).toHaveAttribute("aria-expanded", "false");

    // Following a link inside it closes it too.
    await openAccountMenu(page);
    await account.click();
    await expect(page.getByRole("heading", { name: "My account" })).toBeVisible();
    await expect(button).toHaveAttribute("aria-expanded", "false");
  });
});
