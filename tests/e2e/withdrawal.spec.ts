import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { branding, mockShop, settings } from "../fixtures/shop";

const platform = process.env.STOREFRONT_MULTI_TENANT === "true";
const copy = platform
  ? {
      link: "Vertrag widerrufen",
      name: "Name",
      order: "Bestell- oder Buchungsnummer",
      email: "E-Mail-Adresse",
      submit: "Widerruf bestätigen",
      sent: "Widerruf übermittelt",
      failed: "Dein Widerruf konnte nicht übermittelt werden",
      limited: "Bitte warte einen Moment",
      invalid: "Bitte gib nur einen Namen ohne Internetadresse ein.",
    }
  : {
      link: "Withdraw from your contract",
      name: "Name",
      order: "Order or booking number",
      email: "Email address",
      submit: "Confirm withdrawal",
      sent: "Withdrawal sent",
      failed: "Your withdrawal could not be sent",
      limited: "Please wait a moment",
      invalid: "Please check your details.",
    };
const legal = {
  published: true,
  imprint: { email: "kontakt@example.org" },
  withdrawal_text:
    "Widerrufsrecht\nBeispieltext der Widerrufsbelehrung für Beispielküche, Beispielstraße 1, 12345 Berlin.",
  withdrawal_form: "Muster-Widerrufsformular\nAn Beispielküche:",
};
// The backend answers known and unknown orders with this same body.
const answer = { message: "Dein Widerruf wurde übermittelt." };

async function open(page: Page, body: object = legal) {
  await mockShop(page);
  await page.route("**/api/shop/legal", (route) =>
    route.fulfill({ json: body }),
  );
  await page.goto("/widerruf");
}

async function fill(page: Page, order = "EXAMPLE-1") {
  await page.getByLabel(copy.name, { exact: true }).fill("Erika Muster");
  await page.getByLabel(copy.order).fill(order);
  await page.getByLabel(copy.email).fill("erika@example.org");
}

const submit = (page: Page) => page.getByRole("button", { name: copy.submit });

test("a guest reaches the form from the footer and withdraws without login", async ({
  page,
}) => {
  const sent: { body: unknown; cookies: boolean }[] = [];
  await mockShop(page);
  await page.route("**/api/shop/legal", (route) =>
    route.fulfill({ json: legal }),
  );
  await page.route("**/api/shop/cancellation/", (route) => {
    sent.push({
      body: route.request().postDataJSON(),
      cookies: "cookie" in route.request().headers(),
    });
    return route.fulfill({ json: answer });
  });
  await page.goto("/");
  await page.getByRole("contentinfo").getByText(copy.link).click();
  await expect(page).toHaveURL(/\/widerruf\/?#vertrag-widerrufen$/);
  await submit(page).click();
  expect(sent).toHaveLength(0);
  await fill(page);
  await submit(page).click();
  await expect(page.getByRole("heading", { name: copy.sent })).toBeVisible();
  expect(sent).toEqual([
    {
      body: {
        name: "Erika Muster",
        order_number: "EXAMPLE-1",
        email: "erika@example.org",
      },
      cookies: false,
    },
  ]);
});

test("cannot be submitted into the address bar before the page is ready", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  const page = await context.newPage();
  await page.goto("/widerruf");
  await expect(submit(page)).toBeDisabled();
  await context.close();
});

for (const [status, body, message] of [
  [500, { detail: "Interner Fehler" }, copy.failed],
  [429, { error: "Rate limit exceeded" }, copy.limited],
  [422, { detail: [{ msg: copy.invalid }] }, copy.invalid],
] as const) {
  test(`keeps the entries and names a way out after ${status}`, async ({
    page,
  }) => {
    await open(page);
    await page.route("**/api/shop/cancellation/", (route) =>
      route.fulfill({ status, json: body }),
    );
    await fill(page);
    await submit(page).click();
    const alert = page.locator("main").getByRole("alert");
    await expect(alert).toContainText(message);
    await expect(
      alert.getByRole("link", { name: "kontakt@example.org" }),
    ).toHaveAttribute("href", "mailto:kontakt@example.org");
    await expect(page.getByLabel(copy.order)).toHaveValue("EXAMPLE-1");
    await expect(submit(page)).toBeEnabled();
  });
}

test("the form works while the notice is missing or unavailable", async ({
  page,
}) => {
  await open(page, { published: true });
  await expect(submit(page)).toBeEnabled();
  await page.route("**/api/shop/legal", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.reload();
  await expect(submit(page)).toBeEnabled();
});

test("an external notice stays linked next to the form", async ({ page }) => {
  await mockShop(page);
  await page.route("**/api/shop/legal", (route) =>
    route.fulfill({ json: { published: true } }),
  );
  await page.route("**/api/shop/branding", (route) =>
    route.fulfill({
      json: { ...branding, withdrawal_url: "https://example.com/widerruf" },
    }),
  );
  await page.goto("/widerruf");
  await expect(
    page.getByRole("main").locator('a[href="https://example.com/widerruf"]'),
  ).toBeVisible();
  await expect(submit(page)).toBeEnabled();
});

test("formal address follows the installation setting", async ({ page }) => {
  test.skip(!platform, "German copy only");
  await mockShop(page);
  await page.route("**/api/shop/legal", (route) =>
    route.fulfill({ json: legal }),
  );
  await page.route("**/api/shop/settings", (route) =>
    route.fulfill({ json: { ...settings, guest_address: "sie" } }),
  );
  await page.goto("/widerruf");
  await expect(page.getByText("können Sie den Vertrag hier")).toBeVisible();
  await expect(page.locator("#vertrag-widerrufen")).not.toContainText(
    /\b(Du|Dein|Fülle)\b/,
  );
});

const output = process.env.WITHDRAWAL_SCREENSHOTS;
for (const width of [390, 1280]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`every state fits at ${width}px ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      let status = 200;
      await open(page);
      await page.route("**/api/shop/cancellation/", (route) =>
        route.fulfill({ status, json: status === 200 ? answer : {} }),
      );
      const capture = async (state: string) => {
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        if (!output) return;
        await mkdir(output, { recursive: true });
        await page.screenshot({
          path: resolve(output, `${state}-${width}-${colorScheme}.png`),
          fullPage: true,
          animations: "disabled",
        });
      };
      await expect(page.getByText("Beispieltext der")).toBeVisible();
      await capture("empty");
      await fill(page);
      status = 500;
      await submit(page).click();
      await expect(page.locator("main").getByRole("alert")).toBeVisible();
      await capture("error");
      status = 200;
      const texts: (string | null)[] = [];
      for (const [state, order] of [
        ["sent-found", "EXAMPLE-1"],
        ["sent-not-found", "UNKNOWN-1"],
      ]) {
        await page.reload();
        await fill(page, order);
        await submit(page).click();
        await expect(
          page.getByRole("heading", { name: copy.sent }),
        ).toBeVisible();
        texts.push(await page.getByRole("main").textContent());
        await capture(state);
      }
      expect(texts[0]).toBe(texts[1]);
    });
  }
}
