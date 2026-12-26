"use client";

import { type ReactNode, useEffect, useState } from "react";
import { platformMode } from "@/lib/platform";
import { type Legal, loadLegal } from "./legal";
import {
  publicHref,
  useBranding,
  useLegalResource,
  usePublicSettings,
} from "./runtime";

const english = {
  title: "Withdraw from your contract",
  intro:
    "You can withdraw from your contract online here, without an account. Fill in the fields below and select “Confirm withdrawal”.",
  name: "Name",
  order: "Order or booking number",
  email: "Email address",
  submit: "Confirm withdrawal",
  busy: "Sending …",
  receipt:
    "After you select “Confirm withdrawal”, you will immediately receive an electronic receipt by email.",
  sent: "Withdrawal sent",
  done: "Your withdrawal has been sent. You will receive a receipt by email.",
  invalid: "Please check your details.",
  limited: "Please wait a moment before trying again.",
  failed: "Your withdrawal could not be sent. Please try again.",
  contact: "You can also send it by email to",
  notice: "Withdrawal notice",
  loading: "Loading …",
};

const du: typeof english = {
  title: "Vertrag widerrufen",
  intro:
    "Gemäß § 356a BGB kannst Du den Vertrag hier unmittelbar online widerrufen. Fülle dazu einfach die folgenden Felder aus und klicke auf „Widerruf bestätigen“.",
  name: "Name",
  order: "Bestell- oder Buchungsnummer",
  email: "E-Mail-Adresse",
  submit: "Widerruf bestätigen",
  busy: "Wird übermittelt …",
  receipt:
    "Nach dem Klick auf „Widerruf bestätigen“ erhältst Du umgehend eine elektronische Eingangsbestätigung per E-Mail.",
  sent: "Widerruf übermittelt",
  done: "Dein Widerruf wurde übermittelt. Du erhältst eine Eingangsbestätigung per E-Mail.",
  invalid: "Bitte prüfe Deine Angaben.",
  limited: "Bitte warte einen Moment, bevor Du es erneut versuchst.",
  failed:
    "Dein Widerruf konnte nicht übermittelt werden. Bitte versuche es erneut.",
  contact: "Du kannst ihn auch per E-Mail senden an",
  notice: "Widerrufsbelehrung",
  loading: "Wird geladen …",
};

const sie: typeof english = {
  ...du,
  intro:
    "Gemäß § 356a BGB können Sie den Vertrag hier unmittelbar online widerrufen. Füllen Sie dazu einfach die folgenden Felder aus und klicken Sie auf „Widerruf bestätigen“.",
  receipt:
    "Nach dem Klick auf „Widerruf bestätigen“ erhalten Sie umgehend eine elektronische Eingangsbestätigung per E-Mail.",
  done: "Ihr Widerruf wurde übermittelt. Sie erhalten eine Eingangsbestätigung per E-Mail.",
  invalid: "Bitte prüfen Sie Ihre Angaben.",
  limited: "Bitte warten Sie einen Moment, bevor Sie es erneut versuchen.",
  failed:
    "Ihr Widerruf konnte nicht übermittelt werden. Bitte versuchen Sie es erneut.",
  contact: "Sie können ihn auch per E-Mail senden an",
};

/** Public withdrawal form. The answer never tells whether an order was found. */
function WithdrawalForm({
  copy,
  contact,
}: {
  copy: typeof english;
  contact?: string;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState("");
  useEffect(() => setHydrated(true), []);
  if (sent)
    return (
      <div role="status">
        <h2>{copy.sent}</h2>
        <p>{copy.done}</p>
      </div>
    );
  return (
    <form
      className="sv-booking"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const values = Object.fromEntries(new FormData(event.currentTarget));
        setBusy(true);
        setFailed("");
        try {
          const response = await fetch("/api/shop/cancellation/", {
            method: "POST",
            credentials: "omit",
            redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(values),
          });
          if (response.ok) setSent(true);
          else if (response.status === 422) {
            const problem = (await response.json().catch(() => null)) as {
              detail?: { msg?: string }[];
            } | null;
            setFailed(
              (platformMode && problem?.detail?.[0]?.msg) || copy.invalid,
            );
          } else
            setFailed(response.status === 429 ? copy.limited : copy.failed);
        } catch {
          setFailed(copy.failed);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>{copy.title}</h2>
      <p>{copy.intro}</p>
      <div className="sv-form-grid">
        <label>
          {copy.name}
          <input name="name" autoComplete="name" maxLength={120} required />
        </label>
        <label>
          {copy.order}
          <input name="order_number" maxLength={100} required />
        </label>
        <label>
          {copy.email}
          <input
            name="email"
            type="email"
            autoComplete="email"
            maxLength={255}
            required
          />
        </label>
      </div>
      <p>{copy.receipt}</p>
      {failed && (
        <p role="alert">
          {failed}
          {contact && (
            <>
              {" "}
              {copy.contact} <a href={`mailto:${contact}`}>{contact}</a>.
            </>
          )}
        </p>
      )}
      {/* Submitted before hydration, the browser would put name and email into the URL. */}
      <button className="button" type="submit" disabled={busy || !hydrated}>
        {busy ? copy.busy : copy.submit}
      </button>
    </form>
  );
}

/** The form comes first and never waits for the notice, which may be long or missing. */
export function WithdrawalPage({
  title,
  placeholder,
}: {
  title: string;
  placeholder?: ReactNode;
}) {
  const { links, ready } = useLegalResource();
  const branding = useBranding();
  const { data: settings } = usePublicSettings();
  const [legal, setLegal] = useState<Legal | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    loadLegal(controller.signal).then(setLegal, () => {
      if (!controller.signal.aborted) setLegal(null);
    });
    return () => controller.abort();
  }, []);
  const formal =
    (settings as { guest_address?: string } | null)?.guest_address === "sie";
  const copy = !platformMode ? english : formal ? sie : du;
  const configured = links.withdrawal_url || branding.withdrawal_url;
  // Only the operator's own external page; a relative value would point back here.
  const href = /^https?:\/\//.test(configured ?? "")
    ? publicHref(configured, "")
    : "";
  return (
    <article className="wrap legal page-content">
      <div className="page-intro">
        <h1>{title}</h1>
      </div>
      <section id="vertrag-widerrufen" className="withdrawal-form">
        <WithdrawalForm copy={copy} contact={legal?.imprint?.email} />
      </section>
      {legal === undefined || !ready ? (
        <p className="state" role="status">
          {copy.loading}
        </p>
      ) : legal?.withdrawal_text ? (
        <>
          <h2>{copy.notice}</h2>
          <div className="legal-text">{legal.withdrawal_text}</div>
          {legal.withdrawal_form && (
            <div className="legal-text">{legal.withdrawal_form}</div>
          )}
        </>
      ) : href ? null : (
        (placeholder ?? <p>Diese Angaben sind gerade nicht verfügbar.</p>)
      )}
      {href && (
        <a className="text-link" href={href}>
          {platformMode ? `${title} öffnen` : `Open the ${title.toLowerCase()}`}
        </a>
      )}
    </article>
  );
}
