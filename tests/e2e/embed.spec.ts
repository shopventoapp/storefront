import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mockShop, settings, timewindow } from "../fixtures/shop";
import { translatePage } from "../fixtures/translate";

let server: ChildProcess;
let localOrigin: string;
const origin = "https://storefront.example";
test.beforeAll(async () => {
  server = spawn("bun", ["tests/fixtures/embed-server.ts"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  localOrigin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error("Embed fixture did not start; run bun run build first"),
        ),
      15000,
    );
    server.stdout?.on("data", (chunk) => {
      const match = String(chunk).match(/EMBED_ORIGIN=(\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    server.on("error", reject);
  });
});
test.afterAll(() => server?.kill());
test.afterEach(async ({ context }) => {
  // Tests may end while a frame still loads. "wait" lets the first finished
  // request drop interception, so the others fail with "already handled".
  await context.unrouteAll({ behavior: "ignoreErrors" });
});
test.beforeEach(async ({ context }) => {
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${localOrigin}${url.pathname}${url.search}`,
    });
    await route.fulfill({ response });
  });
});

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const) {
    test(`embed booking ${width} ${colorScheme}: allowed frame and link`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await mockShop(page);
      await page.clock.setFixedTime(new Date("2026-11-10T12:00:00Z"));
      await page.route("**/api/shop/tastings/timewindows**", (route) =>
        route.fulfill({
          json: {
            timewindows: [{ ...timewindow, date: "2026-11-20" }],
            total: 1,
          },
        }),
      );
      const url = `${origin}/embed/booking?location=1&service=tasting&lang=de`;
      await page.route("https://restaurant.example/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html><body style="margin:0"><iframe title="Buchung" src="${url}" style="border:0;width:100%;height:950px"></iframe></body></html>`,
        }),
      );
      await page.goto("https://restaurant.example/");
      const frame = page.frameLocator("iframe");
      await frame
        .getByRole("button", { name: "Veranstaltung buchen", exact: true })
        .click();
      await expect(
        frame.getByRole("heading", { name: "Veranstaltung buchen" }),
      ).toBeVisible();
      await frame.getByRole("button", { name: /Herb workshop/ }).click();
      await expect(frame.locator("form.sv-booking")).toBeVisible();
      await expect(
        frame.locator('form.sv-booking button[type="submit"]'),
      ).toHaveCSS("color", "rgb(255, 249, 245)");
      expect(
        await page
          .frames()[1]
          .evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      ).toBe(true);
      await expect(
        frame.getByText("Die Zahlung öffnet sich in einem neuen Fenster."),
      ).toBeVisible();
      await expect(frame.locator("header")).toHaveCount(0);
      await expect(frame.locator("footer")).toHaveCount(0);
      await expect(frame.locator(".embed-booking")).toBeVisible();
      if (process.env.WIDGET_EVIDENCE_DIR) {
        await mkdir(process.env.WIDGET_EVIDENCE_DIR, { recursive: true });
        await page.frames()[1].evaluate(() => window.scrollTo(0, 0));
        await page.locator("iframe").evaluate(
          (element, height) => {
            element.style.height = `${height}px`;
          },
          await page
            .frames()[1]
            .evaluate(() => document.documentElement.scrollHeight),
        );
        await page.screenshot({
          path: join(
            process.env.WIDGET_EVIDENCE_DIR,
            `embed-${width}-${colorScheme}.png`,
          ),
          fullPage: true,
        });
      }
      const response = await page.goto(url);
      await page
        .getByRole("button", { name: "Veranstaltung buchen", exact: true })
        .click();
      expect(response?.headers()["content-security-policy"]).toBe(
        "frame-ancestors https://storefront.example https://restaurant.example",
      );
      expect(response?.headers()["x-frame-options"]).toBeUndefined();
      await expect(
        page.getByRole("heading", { name: "Veranstaltung buchen" }),
      ).toBeVisible();
      await expect(page.locator("header")).toHaveCount(0);
    });
  }

test("an unapproved website, such as a Wix page, can link but not frame the booking", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await mockShop(page);
  const url = `${origin}/embed/booking?location=1&service=all&lang=de`;
  await page.route("https://deinname.wixsite.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe src="${url}"></iframe><a href="${url}">Reservieren</a>`,
    }),
  );
  await page.goto("https://deinname.wixsite.com/");
  await expect.poll(() => errors.join(" ")).toMatch(/frame-ancestors/);
  await expect(
    page
      .frameLocator("iframe")
      .getByRole("button", { name: "Tisch reservieren", exact: true }),
  ).toHaveCount(0);
  const opened = page.waitForResponse((response) => response.url() === url);
  await page.getByRole("link", { name: "Reservieren" }).click();
  expect((await opened).headers()["content-security-policy"]).toBe(
    "frame-ancestors https://storefront.example https://restaurant.example",
  );
  await expect(
    page.getByRole("button", { name: "Tisch reservieren", exact: true }),
  ).toBeVisible();
});

test("unknown location and service stay calm, other routes deny frames, internal policy is inaccessible", async ({
  page,
  request,
}) => {
  await mockShop(page);
  for (const query of [
    "location=999&service=both",
    "location=1&service=invalid",
    "location=1&service=table",
    "location=1&lang=en",
    "location=-1",
  ]) {
    await page.goto(`${origin}/embed/booking?${query}`);
    if (
      query === "location=999&service=both" ||
      query === "location=1&service=table"
    )
      await page
        .getByRole("button", { name: "Tisch reservieren", exact: true })
        .click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: /nicht verfügbar|keine Buchung möglich/ })
        .first(),
    ).toBeVisible();
  }
  const other = await request.get(`${localOrigin}/events`);
  expect(other.headers()["x-frame-options"]).toBe("DENY");
  expect(
    (await request.get(`${localOrigin}/api/edge/embed-policy`)).status(),
  ).toBe(404);
});

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const) {
    test(`table embed ${width} ${colorScheme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await page.clock.setFixedTime(new Date("2026-11-10T12:00:00Z"));
      await mockShop(page);
      await page.route("**/api/shop/tastings/locations", (route) =>
        route.fulfill({
          json: {
            locations: [
              {
                id: 1,
                location_name: "Testatelier",
                table_reservations_enabled: true,
              },
            ],
            total: 1,
          },
        }),
      );
      await page.route(
        "**/api/table-reservations/public/settings?location_id=1",
        (route) =>
          route.fulfill({
            json: {
              ready: true,
              turnstile_site_key: "1x00000000000000000000AA",
              online_party_min: 2,
              online_party_max: 8,
              opening_hours: [{ weekday: 4, opens: "12:00", closes: "23:00" }],
              opening_exceptions: [],
            },
          }),
      );
      const url = `${origin}/embed/booking?location=1&service=both&lang=de`;
      await page.route("https://restaurant.example/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html><body style="margin:0"><iframe title="Buchung" src="${url}" style="border:0;width:100%;height:950px"></iframe></body></html>`,
        }),
      );
      await page.goto("https://restaurant.example/");
      await page
        .frameLocator("iframe")
        .getByRole("button", { name: "Tisch reservieren", exact: true })
        .click();
      const form = page.frameLocator("iframe").locator("form.sv-reservation");
      for (const name of ["AGB", "Datenschutzerklärung"]) {
        await expect(
          form.getByRole("link", { name, exact: true }),
        ).toHaveAttribute("target", "_blank");
        await expect(
          form.getByRole("link", { name, exact: true }),
        ).toHaveAttribute("rel", "noopener");
      }
      await expect(form).toBeVisible();
      await form.locator('[name="date"]').fill("20.11.2026");
      await form.locator('[name="time"]').fill("18:30");
      await expect(form.locator('[name="time"]')).not.toHaveAttribute(
        "aria-invalid",
        "true",
      );
      for (const [name, path] of [
        ["AGB", "/agb/"],
        ["Datenschutzerklärung", "/datenschutz/"],
      ]) {
        const popupPromise = context.waitForEvent("page");
        await form.getByRole("link", { name, exact: true }).click();
        const popup = await popupPromise;
        await popup.waitForLoadState();
        expect(new URL(popup.url()).pathname.replace(/\/$/, "")).toBe(
          path.replace(/\/$/, ""),
        );
        expect(popup.mainFrame().parentFrame()).toBeNull();
        expect(page.frames()[1].url()).toBe(url);
        await expect(form.locator('[name="time"]')).toHaveValue("18:30");
        await popup.close();
      }
      expect(
        await page
          .frames()[1]
          .evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      ).toBe(true);
      if (process.env.WIDGET_EVIDENCE_DIR) {
        await page.frames()[1].evaluate(() => window.scrollTo(0, 0));
        await page.locator("iframe").evaluate(
          (element, height) => {
            element.style.height = `${height}px`;
          },
          await page
            .frames()[1]
            .evaluate(() => document.documentElement.scrollHeight),
        );
        await page.screenshot({
          path: join(
            process.env.WIDGET_EVIDENCE_DIR,
            `embed-table-${width}-${colorScheme}.png`,
          ),
          fullPage: true,
        });
      }
    });
  }

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const)
    test(`paid tasting ${width} ${colorScheme} leaves frame and returns top-level`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await mockShop(page);
      await page.route("https://challenges.cloudflare.com/**", (route) =>
        route.fulfill({
          contentType: "application/javascript",
          body: "window.turnstile = { render: (element, options) => { queueMicrotask(() => options.callback('synthetic-token')); return 'synthetic-widget'; }, remove: () => {}, reset: () => {} };",
        }),
      );
      let submitted = false;
      await page.route("**/api/shop/**", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        submitted = true;
        expect(route.request().headers().cookie).toBeUndefined();
        expect(route.request().postDataJSON().terms_privacy_accepted).toBe(
          true,
        );
        await route.fulfill({
          json: {
            success: true,
            order_number: "EMBED-TEST",
            checkout_url: "https://checkout.stripe.com/c/pay/test_embed",
          },
        });
      });
      await context.route("https://checkout.stripe.com/**", (route) => {
        return route.fulfill({
          contentType: "text/html",
          body: `<a href="${origin}/buchung?outcome=success">Return to booking</a>`,
          headers: { "X-Frame-Options": "DENY" },
        });
      });
      await context.route(`${origin}/buchung**`, async (route) => {
        const response = await route.fetch({ url: `${localOrigin}/buchung` });
        await route.fulfill({ response });
      });
      const url = `${origin}/embed/booking?location=1&service=tasting`;
      await page.route("https://restaurant.example/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<iframe src="${url}"></iframe>`,
        }),
      );
      await page.goto("https://restaurant.example/");
      const frame = page.frameLocator("iframe");
      await frame
        .getByRole("button", { name: "Veranstaltung buchen", exact: true })
        .click();
      await frame.getByRole("button", { name: /Herb workshop/ }).click();
      const form = frame.locator("form.sv-booking");
      await expect(form).toBeVisible();
      await form.getByRole("combobox").first().selectOption("workshop-slot");
      await form.getByLabel("Vorname", { exact: true }).fill("Test");
      await form.getByLabel("Nachname", { exact: true }).fill("Guest");
      await form
        .getByLabel("E-Mail-Adresse", { exact: true })
        .fill("test@example.com");
      await form.getByRole("checkbox").check();
      const popupBlocked = width === 1280 && colorScheme === "dark";
      if (popupBlocked)
        await page.frames()[1].evaluate(() => {
          window.open = () => null;
        });
      const popupPromise = context.waitForEvent("page");
      await form
        .getByRole("button", { name: /zahlungspflichtig|buchen/i })
        .last()
        .click();
      if (popupBlocked)
        await frame
          .getByRole("link", { name: "Weiter zur Zahlung", exact: true })
          .click();
      const popup = await popupPromise;
      await expect(popup).toHaveURL(
        "https://checkout.stripe.com/c/pay/test_embed",
      );
      expect(popup.mainFrame().parentFrame()).toBeNull();
      expect(submitted).toBe(true);
      expect(page.frames()[1].url()).toBe(url);
      await popup.getByRole("link", { name: "Return to booking" }).click();
      // The top-level return uses the storefront language, unlike the German embed.
      await expect(
        popup.getByRole("heading", {
          name: /^(Deine Buchung|Your booking)$/,
          exact: true,
        }),
      ).toBeVisible();
      expect(popup.mainFrame().parentFrame()).toBeNull();
    });

test("a translated widget keeps date, seats, price and cart current", async ({
  page,
}) => {
  await mockShop(page);
  await page.clock.setFixedTime(new Date("2026-11-10T12:00:00Z"));
  await page.route("**/api/shop/tastings/timewindows**", (route) =>
    route.fulfill({
      json: {
        timewindows: [
          { ...timewindow, date: "2026-11-20" },
          {
            ...timewindow,
            id: "later",
            timewindow_id: "later",
            date: "2026-12-04",
          },
        ],
        total: 2,
      },
    }),
  );
  await page.goto(`${origin}/embed/booking?location=1&service=all`);
  await page
    .getByRole("button", { name: "Veranstaltung buchen", exact: true })
    .click();
  await page
    .getByRole("button", { name: /Herb workshop/ })
    .first()
    .click();
  const form = page.locator("form.sv-booking");
  const summary = form.locator("section.sv-summary");
  await form.locator("select").first().selectOption("workshop-slot");
  await expect(summary).toContainText("20.11.2026");
  await translatePage(page);
  await form.locator("select").first().selectOption("later");
  await form.locator('select[id$="-count"]').selectOption("3");
  await expect(summary).toContainText("04.12.2026");
  await expect(summary).not.toContainText("20.11.2026");
  await expect(summary).toContainText("3 Plätze");
  await expect(summary.locator("strong")).toHaveText(/^147,00\s€$/);

  await page
    .getByRole("button", { name: "Gutschein kaufen", exact: true })
    .click();
  await page
    .locator('a[href*="/shop/gutscheine/zeit-gutschein"]')
    .first()
    .click();
  await page
    .getByRole("button", { name: /In den Warenkorb/ })
    .first()
    .click();
  await page.locator('a[href="/warenkorb"]').first().click();
  await expect(page.getByText("1 Artikel", { exact: true })).toBeVisible();
  await translatePage(page);
  await page
    .getByRole("group", { name: "Menge Give time together" })
    .getByRole("button")
    .last()
    .click();
  await expect(page.getByText("2 Artikel", { exact: true })).toBeVisible();
});

test("embed explains unavailable online payments", async ({ page }) => {
  await mockShop(page);
  await page.route("**/api/shop/payments/status", (route) =>
    route.fulfill({ json: { online_payments_enabled: false } }),
  );
  await page.goto(`${origin}/embed/booking?location=1&service=tasting`);
  await page
    .getByRole("button", { name: "Veranstaltung buchen", exact: true })
    .click();
  await expect(
    page.getByText(
      "Kartenzahlung ist bald verfügbar. Du kannst weiterhin Gutscheine einlösen.",
    ),
  ).toBeVisible();
});

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const) {
    test(`loader ${width} ${colorScheme}: popup focus, malformed messages and consent`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await mockShop(page);
      await page.route("https://restaurant.example/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="popup">Jetzt buchen</a><script src="${origin}/embed/loader.js" defer></script>`,
        }),
      );
      await page.goto("https://restaurant.example/");
      await page.getByRole("link", { name: "Jetzt buchen" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const frame = page.frameLocator("iframe");
      await expect(
        frame.getByRole("button", { name: "Gutschein kaufen" }),
      ).toBeVisible();
      await expect
        .poll(() => page.locator("iframe").getAttribute("height"))
        .not.toBe("720");
      const child = page.frames().find((f) => f.url().startsWith(origin));
      if (!child) throw new Error("Missing booking frame");
      const height = await page.locator("iframe").getAttribute("height");
      await page.evaluate(() => {
        const iframe = document.querySelector("iframe");
        if (!iframe) throw new Error("Missing frame");
        const data = {
          namespace: "shopvento.booking",
          version: 1,
          instanceId: iframe.name,
          event: "resize",
          height: 3999,
        };
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "https://storefront.example",
            source: window,
            data,
          }),
        );
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "https://evil.example",
            source: iframe.contentWindow,
            data,
          }),
        );
        for (const value of [
          null,
          [],
          "malformed",
          { ...data, version: 2 },
          { ...data, instanceId: "unknown" },
        ])
          window.dispatchEvent(
            new MessageEvent("message", {
              origin: "https://storefront.example",
              source: iframe.contentWindow,
              data: value,
            }),
          );
      });
      expect(await page.locator("iframe").getAttribute("height")).toBe(height);
      await child.evaluate(() => {
        const base = {
          namespace: "shopvento.booking",
          version: 1,
          instanceId: window.name,
        };
        window.parent.postMessage(
          { ...base, event: "ready", analytics: true },
          "https://restaurant.example",
        );
        window.parent.postMessage(
          {
            ...base,
            event: "booking_confirmed",
            service: "table",
            eventId: "before-consent",
          },
          "https://restaurant.example",
        );
        window.parent.postMessage(
          { ...base, event: "resize", height: "999999" },
          "https://restaurant.example",
        );
      });
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { dataLayer?: unknown[] }).dataLayer || [],
        ),
      ).toEqual([]);
      await page.evaluate(() =>
        (
          window as unknown as {
            ShopventoBooking: { setConsent(v: boolean): void };
          }
        ).ShopventoBooking.setConsent(true),
      );
      await child.evaluate(() => {
        const base = {
          namespace: "shopvento.booking",
          version: 1,
          instanceId: window.name,
          event: "booking_confirmed",
          service: "table",
          eventId: "confirmed",
        };
        window.parent.postMessage(
          { ...base, email: "must-not-leak" },
          "https://restaurant.example",
        );
        window.parent.postMessage(base, "https://restaurant.example");
        window.parent.postMessage(
          { ...base, eventId: "invalid", service: "secret" },
          "https://restaurant.example",
        );
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { dataLayer: unknown[] }).dataLayer,
          ),
        )
        .toEqual([{ event: "shopvento_booking_confirmed", service: "table" }]);
      await page.evaluate(() =>
        (
          window as unknown as {
            ShopventoBooking: { setConsent(v: boolean): void };
          }
        ).ShopventoBooking.setConsent(false),
      );
      await child.evaluate(() =>
        window.parent.postMessage(
          {
            namespace: "shopvento.booking",
            version: 1,
            instanceId: window.name,
            event: "booking_confirmed",
            service: "table",
            eventId: "after-withdrawal",
          },
          "https://restaurant.example",
        ),
      );
      await frame
        .getByRole("button", { name: "Tisch reservieren", exact: true })
        .focus();
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(
        page.getByRole("link", { name: "Jetzt buchen" }),
      ).toBeFocused();
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { dataLayer: unknown[] }).dataLayer.length,
        ),
      ).toBe(1);
    });
  }

test("voucher service keeps catalogue and cart inside the embed without login", async ({
  page,
  context,
}) => {
  await mockShop(page);
  await page.route("**/api/shop/settings", (route) =>
    route.fulfill({
      json: { ...settings, shop_checkout_review_required: true },
    }),
  );
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.turnstile={render:(_,o)=>{queueMicrotask(()=>o.callback('synthetic'));return 'w';},remove:()=>{},reset:()=>{}}",
    }),
  );
  await page.route("**/api/shop/checkout/create-checkout-session", (route) => {
    expect(route.request().headers().cookie).toBeUndefined();
    expect(route.request().postDataJSON().turnstile_token).toBe("synthetic");
    return route.fulfill({
      json: {
        status: "payment_required",
        order_id: "synthetic",
        checkout_url: "https://checkout.stripe.com/c/pay/voucher",
      },
    });
  });
  await context.route("https://checkout.stripe.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Payment step</h1>" }),
  );
  await page.goto(`${origin}/embed/booking?location=1&service=voucher`);
  await page
    .getByRole("button", { name: "Gutschein kaufen", exact: true })
    .click();
  await expect(
    page.getByText("Give time together", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Herb kit", { exact: true })).toHaveCount(0);
  await page
    .locator('a[href*="/shop/gutscheine/zeit-gutschein"]')
    .first()
    .click();
  await page
    .getByRole("button", { name: /In den Warenkorb/ })
    .first()
    .click();
  await page.locator('a[href="/warenkorb"]').first().click();
  await expect(
    page.getByText("Give time together", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Zur Kasse/ }).first(),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: /Zur Kasse/ })
    .first()
    .click();
  await expect(page.locator("#email")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Als Gast fortfahren" }),
  ).toHaveCount(0);
  for (const name of ["AGB", "Widerruf", "Datenschutz"]) {
    const legal = page
      .locator('section[aria-label="Gutschein kaufen"]')
      .getByRole("link", { name, exact: false })
      .first();
    const opened = context.waitForEvent("page");
    await legal.click();
    const tab = await opened;
    await expect(tab).toHaveURL(
      new RegExp(
        name === "AGB"
          ? "/agb"
          : name === "Widerruf"
            ? "/widerruf"
            : "/datenschutz",
      ),
    );
    await expect(
      page.getByRole("link", { name: "Weiter zur Zahlung", exact: true }),
    ).toHaveCount(0);
    await tab.close();
  }
  await page.locator("#first_name").fill("Demo");
  await page.locator("#last_name").fill("Guest");
  await page.locator("#email").fill("demo@example.org");
  await page.locator("#terms").check();
  const popupPromise = context.waitForEvent("page");
  await page
    .getByRole("button", { name: "Zahlungspflichtig bestellen", exact: true })
    .click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://checkout.stripe.com/c/pay/voucher");
  expect(popup.mainFrame().parentFrame()).toBeNull();
  expect(new URL(page.url()).pathname).toBe("/embed/booking");
});

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] as const) {
    test(`private inquiry ${width} ${colorScheme} is guest-only and remains pending`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await mockShop(page);
      await page.route("https://challenges.cloudflare.com/**", (route) =>
        route.fulfill({
          contentType: "application/javascript",
          body: "window.turnstile={render:(_,o)=>{queueMicrotask(()=>o.callback('synthetic'));return 'w';},remove:()=>{}}",
        }),
      );
      let requests = 0;
      await page.route("**/api/shop/private-event-requests", async (route) => {
        requests++;
        expect(route.request().headers().cookie).toBeUndefined();
        expect(route.request().postDataJSON()).toMatchObject({
          franchise_location_id: 1,
          guests_provisional: 20,
          terms_privacy_accepted: true,
          turnstile_token: "synthetic",
        });
        await route.fulfill({
          status: 201,
          json: {
            status: "inquiry",
            message:
              "Deine Anfrage ist eingegangen. Es wurde noch nichts gebucht.",
          },
        });
      });
      await page.goto(`${origin}/embed/booking?location=1&service=private`);
      await page
        .getByRole("button", {
          name: "Private Veranstaltung anfragen",
          exact: true,
        })
        .click();
      const form = page.locator("form.sv-booking");
      for (const [name, value] of Object.entries({
        title: "Feier",
        contact_name: "Test Guest",
        contact_email: "guest@example.org",
        date: "2027-01-04",
        start_time: "18:00",
        end_time: "22:00",
        guests_provisional: "20",
      }))
        await form.locator(`[name="${name}"]`).fill(value);
      await form.getByRole("checkbox").check();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (process.env.WIDGET_EVIDENCE_DIR)
        await page.screenshot({
          path: join(
            process.env.WIDGET_EVIDENCE_DIR,
            `private-${width}-${colorScheme}.png`,
          ),
          fullPage: true,
        });
      await form.getByRole("button", { name: /Anfrage senden/ }).click();
      await expect(page.getByRole("status")).toContainText(
        "noch nichts gebucht",
      );
      expect(requests).toBe(1);
      await expect(
        page.getByRole("link", { name: "Anmelden" }),
      ).toHaveAttribute("target", "_blank");
    });
  }

test("owner analytics opt-out reaches an open widget within a minute", async ({
  page,
}) => {
  await mockShop(page);
  let permitted = true;
  await page.clock.install();
  await page.route(`${origin}/embed/config`, (route) =>
    route.fulfill({
      json: {
        allowed_origins: ["https://restaurant.example"],
        analytics: permitted,
      },
    }),
  );
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="inline">Buchen</a><script src="${origin}/embed/loader.js" defer></script>`,
    }),
  );
  await page.goto("https://restaurant.example/");
  await expect(
    page
      .frameLocator("iframe")
      .getByRole("button", { name: "Gutschein kaufen" }),
  ).toBeVisible();
  await page.clock.runFor(1000);
  await page.evaluate(() =>
    (
      window as unknown as {
        ShopventoBooking: { setConsent(v: boolean): void };
      }
    ).ShopventoBooking.setConsent(true),
  );
  const child = page.frames().find((frame) => frame.url().startsWith(origin));
  if (!child) throw new Error("Missing booking frame");
  const emit = () =>
    child.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("shopvento:embed", {
          detail: { event: "booking_confirmed", service: "table" },
        }),
      ),
    );
  await emit();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { dataLayer?: unknown[] }).dataLayer?.length,
      ),
    )
    .toBe(1);
  permitted = false;
  const refresh = page.waitForResponse(`${origin}/embed/config`);
  await page.clock.fastForward(60001);
  await refresh;
  await page.clock.runFor(200);
  await emit();
  await page.clock.runFor(200);
  expect(
    await page.evaluate(
      () => (window as unknown as { dataLayer: unknown[] }).dataLayer.length,
    ),
  ).toBe(1);
});

for (const service of ["all", "voucher"]) {
  test(`disabled guest checkout hides voucher entry for ${service}`, async ({
    page,
  }) => {
    await mockShop(page);
    await page.route("**/api/shop/settings", (route) =>
      route.fulfill({
        json: { ...settings, guest_shop_checkout_enabled: false },
      }),
    );
    await page.goto(`${origin}/embed/booking?location=1&service=${service}`);
    await expect(
      page.getByText(
        service === "all"
          ? "Wähle Dein Angebot, um zu starten."
          : "Dieses Angebot ist gerade nicht verfügbar.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Gutschein kaufen", exact: true }),
    ).toHaveCount(0);
  });
}

for (const address of ["du", "sie"]) {
  for (const status of [0, 200, 400, 422, 429, 503]) {
    test(`inquiry errors ${address} ${status} preserve address and retry semantics`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 1000 });
      await page.emulateMedia({
        colorScheme: address === "sie" ? "dark" : "light",
      });
      await mockShop(page);
      await page.route("**/api/shop/settings", (route) =>
        route.fulfill({ json: { ...settings, guest_address: address } }),
      );
      await page.route("https://challenges.cloudflare.com/**", (route) =>
        route.fulfill({
          contentType: "application/javascript",
          body: "window.turnstile={render:(_,o)=>{queueMicrotask(()=>o.callback('synthetic'));return 'w';},remove:()=>{},reset:()=>{}}",
        }),
      );
      const reason =
        address === "sie"
          ? "Bitte wählen Sie einen zukünftigen Termin."
          : "Bitte wähle einen zukünftigen Termin.";
      await page.route("**/api/shop/private-event-requests", (route) =>
        status === 0
          ? route.abort("failed")
          : route.fulfill({
              status,
              json: status === 422 ? { detail: reason } : {},
            }),
      );
      await page.goto(`${origin}/embed/booking?location=1&service=private`);
      await expect(
        page.getByText(
          address === "sie"
            ? "Wählen Sie Ihr Angebot, um zu starten."
            : "Wähle Dein Angebot, um zu starten.",
          { exact: true },
        ),
      ).toBeVisible();
      await page
        .getByRole("button", {
          name: "Private Veranstaltung anfragen",
          exact: true,
        })
        .click();
      const form = page.locator("form.sv-booking");
      await expect(
        form.getByText(address === "sie" ? "Ihr Name" : "Dein Name", {
          exact: true,
        }),
      ).toBeVisible();
      for (const [name, value] of Object.entries({
        title: "Feier",
        contact_name: "Test Guest",
        contact_email: "guest@example.org",
        date: "2027-01-04",
        start_time: "18:00",
        end_time: "22:00",
        guests_provisional: "20",
      }))
        await form.locator(`[name="${name}"]`).fill(value);
      await form.getByRole("checkbox").check();
      await form.getByRole("button", { name: /Anfrage senden/ }).click();
      await expect(form.getByRole("alert")).toHaveText(
        status === 422
          ? reason
          : status === 429
            ? address === "sie"
              ? "Bitte warten Sie einen Moment, bevor Sie es erneut versuchen."
              : "Bitte warte einen Moment, bevor Du es erneut versuchst."
            : status === 400
              ? address === "sie"
                ? "Ihre Anfrage konnte nicht verarbeitet werden. Bitte prüfen Sie Ihre Angaben."
                : "Deine Anfrage konnte nicht verarbeitet werden. Bitte prüfe Deine Angaben."
              : address === "sie"
                ? "Das Ergebnis ist unklar. Bitte fragen Sie beim Standort nach, bevor Sie erneut anfragen."
                : "Das Ergebnis ist unklar. Bitte frage beim Standort nach, bevor Du erneut anfragst.",
      );
      if (process.env.WIDGET_EVIDENCE_DIR && status === 503)
        await page.screenshot({
          path: join(
            process.env.WIDGET_EVIDENCE_DIR,
            `inquiry-error-${address}-390.png`,
          ),
          fullPage: true,
        });
      if (status >= 400 && status < 500)
        await expect(
          form.getByRole("button", { name: /Anfrage senden/ }),
        ).toBeEnabled();
      else
        await expect(
          form.getByRole("button", { name: /Anfrage senden/ }),
        ).toBeDisabled();
    });
  }
}

test("analytics off sends no booking events to the host", async ({ page }) => {
  await mockShop(page);
  await page.route(`${origin}/embed/config`, (route) =>
    route.fulfill({
      json: {
        allowed_origins: ["https://restaurant.example"],
        analytics: false,
      },
    }),
  );
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<script>window.received=[];addEventListener('message', e=>window.received.push(e.data.event))</script><a href="${origin}/embed/booking?location=1&service=all" data-shopvento="inline">Buchen</a><script src="${origin}/embed/loader.js" defer></script>`,
    }),
  );
  await page.goto("https://restaurant.example/");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { received: string[] }).received.includes(
          "resize",
        ),
      ),
    )
    .toBe(true);
  await page
    .frameLocator("iframe")
    .getByRole("button", { name: "Gutschein kaufen", exact: true })
    .click();
  const child = page.frames().find((frame) => frame.url().startsWith(origin));
  if (!child) throw new Error("Missing frame");
  await child.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("shopvento:embed", {
        detail: { event: "booking_confirmed", service: "private" },
      }),
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { received: string[] }).received.includes(
          "close_requested",
        ),
      ),
    )
    .toBe(true);
  expect(
    await page.evaluate(() =>
      (window as unknown as { received: string[] }).received.filter((event) =>
        event?.startsWith("booking_"),
      ),
    ),
  ).toEqual([]);
});

test("switched-off widget cannot be framed, the plain link still works", async ({
  page,
}) => {
  await mockShop(page);
  await page.route(`${origin}/embed/booking**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${localOrigin.replace("127.0.0.1", "localhost")}${url.pathname}${url.search}`,
    });
    await route.fulfill({ response });
  });
  const url = `${origin}/embed/booking?location=1&service=all`;
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe src="${url}"></iframe>`,
    }),
  );
  const framed = page.waitForResponse((response) =>
    response.url().startsWith(`${origin}/embed/booking`),
  );
  await page.goto("https://restaurant.example/");
  const headers = (await framed).headers();
  expect(headers["content-security-policy"]).toBe("frame-ancestors 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");
  await expect(
    page.frameLocator("iframe").getByRole("button", { name: /Tisch/ }),
  ).toHaveCount(0);
  await page.goto(url);
  await expect(
    page.getByRole("button", { name: "Tisch reservieren", exact: true }),
  ).toBeVisible();
});

test("a repeated snippet mounts each link once", async ({ page }) => {
  await mockShop(page);
  const snippet = `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="inline">Buchen</a><script src="${origin}/embed/loader.js"></script>`;
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `${snippet}<p>Text</p>${snippet}`,
    }),
  );
  await page.goto("https://restaurant.example/");
  await expect(page.locator("iframe")).toHaveCount(2);
});

test("popup text survives a website without a charset", async ({ page }) => {
  const loader = readFileSync("public/embed/loader.js", "utf8");
  expect(loader).not.toMatch(/[^\t\n\r -~]/);
  await mockShop(page);
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      headers: { "Content-Type": "text/html" },
      body: `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="popup">Reservieren</a><script src="${origin}/embed/loader.js" defer></script>`,
    }),
  );
  // Some servers name no charset for scripts either.
  await page.route(`${origin}/embed/loader.js`, (route) =>
    route.fulfill({
      headers: { "Content-Type": "application/javascript" },
      body: loader,
    }),
  );
  await page.goto("https://restaurant.example/");
  expect(await page.evaluate(() => document.characterSet)).not.toBe("UTF-8");
  await page.getByRole("link", { name: "Reservieren" }).click();
  await expect(
    page.getByRole("button", { name: "Schließen", exact: true }),
  ).toBeVisible();
});

test("saved shop colours reach the widget without a new snippet", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === "webkit",
    "Intercepted stylesheets stay in WebKit's memory cache; a real server is revalidated.",
  );
  await mockShop(page);
  let primary = "#0b5d1e";
  await page.route("**/branding/theme.css", (route) =>
    route.fulfill({
      contentType: "text/css",
      headers: { "Cache-Control": "no-cache" },
      body: `:root{--brand-primary:${primary};--brand-primary-foreground:#fff}`,
    }),
  );
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="inline">Buchen</a><script src="${origin}/embed/loader.js" defer></script>`,
    }),
  );
  const button = page
    .frameLocator("iframe")
    .getByRole("button", { name: "Tisch reservieren", exact: true });
  await page.goto("https://restaurant.example/");
  await expect(button).toHaveCSS("background-color", "rgb(11, 93, 30)");
  primary = "#7a1f5c";
  await page.reload();
  await expect(button).toHaveCSS("background-color", "rgb(122, 31, 92)");
});

// Safari and strict browsers deny storage to embedded third parties.
test("guests can reserve and order while the browser blocks storage and cookies", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    if (window.parent === window) return;
    for (const name of ["localStorage", "sessionStorage", "indexedDB"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("Denied", "SecurityError");
        },
      });
    Object.defineProperty(document, "cookie", { get: () => "", set() {} });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-11-10T12:00:00Z"));
  await mockShop(page);
  await page.route("**/api/shop/settings", (route) =>
    route.fulfill({
      json: { ...settings, shop_checkout_review_required: true },
    }),
  );
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.turnstile={render:(_,o)=>{queueMicrotask(()=>o.callback?.('synthetic'));return 'w';},getResponse:()=>'synthetic',remove:()=>{},reset:()=>{}}",
    }),
  );
  await page.route("**/api/shop/tastings/locations", (route) =>
    route.fulfill({
      json: {
        locations: [
          {
            id: 1,
            location_name: "Testatelier",
            table_reservations_enabled: true,
          },
        ],
        total: 1,
      },
    }),
  );
  await page.route("**/api/table-reservations/public/settings**", (route) =>
    route.fulfill({
      json: {
        ready: true,
        turnstile_site_key: "1x00000000000000000000AA",
        online_party_min: 2,
        online_party_max: 8,
        opening_hours: [{ weekday: 4, opens: "12:00", closes: "23:00" }],
        opening_exceptions: [],
      },
    }),
  );
  let reserved = 0;
  await page.route("**/api/table-reservations/public", (route) => {
    reserved++;
    return route.fulfill({ status: 201, json: { status: "confirmed" } });
  });
  await page.route("**/api/shop/checkout/create-checkout-session", (route) =>
    route.fulfill({
      json: {
        status: "payment_required",
        order_id: "synthetic",
        checkout_url: "https://checkout.stripe.com/c/pay/voucher",
      },
    }),
  );
  await context.route("https://checkout.stripe.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Payment step</h1>" }),
  );
  await page.route("https://restaurant.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<a href="${origin}/embed/booking?location=1&service=all" data-shopvento="inline">Buchen</a><script src="${origin}/embed/loader.js" defer></script>`,
    }),
  );
  await page.goto("https://restaurant.example/");
  const frame = page.frameLocator("iframe");
  await frame
    .getByRole("button", { name: "Tisch reservieren", exact: true })
    .click();
  const form = frame.locator("form.sv-reservation");
  await form.locator('[name="date"]').fill("20.11.2026");
  await form.locator('[name="time"]').fill("18:30");
  await form.locator('[name="name"]').fill("Demo Guest");
  await form.locator('[name="email"]').fill("demo@example.org");
  await form.locator('button[type="submit"]').click();
  await expect.poll(() => reserved).toBe(1);

  await frame
    .getByRole("button", { name: "Gutschein kaufen", exact: true })
    .click();
  await frame
    .locator('a[href*="/shop/gutscheine/zeit-gutschein"]')
    .first()
    .click();
  await frame
    .getByRole("button", { name: /In den Warenkorb/ })
    .first()
    .click();
  await frame.locator('a[href="/warenkorb"]').first().click();
  await frame
    .getByRole("button", { name: /Zur Kasse/ })
    .first()
    .click();
  await frame.locator("#first_name").fill("Demo");
  await frame.locator("#last_name").fill("Guest");
  await frame.locator("#email").fill("demo@example.org");
  await frame.locator("#terms").check();
  const payment = context.waitForEvent("page");
  await frame.getByRole("button", { name: /Zahlungspflichtig/ }).click();
  await expect(await payment).toHaveURL(
    "https://checkout.stripe.com/c/pay/voucher",
  );
  expect(errors).toEqual([]);
});
