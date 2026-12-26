import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { mockShop, settings } from "../fixtures/shop";

const platform = process.env.STOREFRONT_MULTI_TENANT === "true";
const copy = platform
  ? {
      submit: "Reservierung stornieren",
      done: "Reservierung storniert",
      invalid: "Dieser Link ist ungültig",
      limited: "Bitte warte einen Moment",
      failed: "Deine Reservierung konnte nicht storniert werden",
    }
  : {
      submit: "Cancel reservation",
      done: "Reservation cancelled",
      invalid: "This link is not valid",
      limited: "Please wait a moment",
      failed: "Your reservation could not be cancelled",
    };
const started =
  "Diese Reservierung hat bereits begonnen oder ist vorbei. Online lässt sie sich nicht mehr stornieren.";
const token = "synthetic-cancel-token";
const submit = (page: Page) =>
  page.locator("main").getByRole("button", { name: copy.submit });

/** Answer the cancel endpoint and record every request that reaches it. */
async function open(
  page: Page,
  status = 200,
  body: object = { status: "cancelled" },
  query = `?token=${token}`,
) {
  const sent: { method: string; body: unknown }[] = [];
  await mockShop(page);
  await page.route("**/api/table-reservations/**", (route) => {
    const request = route.request();
    sent.push({ method: request.method(), body: request.postDataJSON() });
    return route.fulfill({ status, json: body });
  });
  await page.goto(`/reservierung/stornieren${query}`);
  return sent;
}

test("opening the link cancels nothing, only the button does", async ({
  page,
}) => {
  const sent = await open(page);
  await expect(submit(page)).toBeEnabled();
  await page.waitForLoadState("networkidle");
  expect(sent).toEqual([]);
  await submit(page).click();
  // The API gives an already cancelled reservation the same answer.
  await expect(page.getByRole("heading", { name: copy.done })).toBeVisible();
  await expect(submit(page)).toHaveCount(0);
  expect(sent).toEqual([{ method: "POST", body: { token } }]);
});

test("a link without a token offers no cancellation", async ({ page }) => {
  const sent = await open(page, 200, {}, "");
  await expect(page.locator("main").getByRole("alert")).toContainText(
    copy.invalid,
  );
  await expect(submit(page)).toHaveCount(0);
  expect(sent).toEqual([]);
});

for (const [name, status, detail, message, retry] of [
  ["unknown token", 404, "Reservierung nicht gefunden", copy.invalid, false],
  [
    "started or past reservation",
    409,
    started,
    platform ? started : "can no longer be cancelled online",
    false,
  ],
  ["rate limit", 429, "Rate limit exceeded", copy.limited, true],
  ["server error", 500, "Interner Fehler", copy.failed, true],
] as const) {
  test(`explains ${name}`, async ({ page }) => {
    await open(page, status, { detail });
    await submit(page).click();
    await expect(page.locator("main").getByRole("alert")).toContainText(
      message,
    );
    await expect(submit(page)).toHaveCount(retry ? 1 : 0);
  });
}

test("addresses guests formally when the installation does", async ({
  page,
}) => {
  test.skip(!platform, "German copy");
  await mockShop(page);
  await page.route("**/api/shop/settings", (route) =>
    route.fulfill({ json: { ...settings, guest_address: "sie" } }),
  );
  await page.goto(`/reservierung/stornieren?token=${token}`);
  await expect(page.locator("main")).toContainText("Möchten Sie Ihre");
});

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const)
    test(`layout at ${width} px, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      const folder = process.env.CANCEL_EVIDENCE_DIR;
      if (folder) await mkdir(folder, { recursive: true });
      const shot = async (name: string) => {
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (folder)
          await page.screenshot({
            path: resolve(folder, `${name}-${width}-${colorScheme}.png`),
          });
      };
      await open(page, 409, { detail: started });
      await expect(submit(page)).toBeEnabled();
      await shot("cancel-open");
      await submit(page).click();
      await expect(page.locator("main").getByRole("alert")).toBeVisible();
      await shot("cancel-past");
      await open(page);
      await submit(page).click();
      await expect(
        page.getByRole("heading", { name: copy.done }),
      ).toBeVisible();
      await shot("cancel-done");
    });
