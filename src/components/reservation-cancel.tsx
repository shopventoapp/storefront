"use client";

import { useEffect, useState } from "react";
import { platformMode } from "@/lib/platform";
import { usePublicSettings } from "./runtime";

const english = {
  title: "Cancel your reservation",
  intro:
    "Would you like to cancel your reservation? You will find the date and time in your email.",
  submit: "Cancel reservation",
  busy: "Cancelling …",
  doneTitle: "Reservation cancelled",
  done: "Your reservation is cancelled. We hope to see you another time.",
  again: "Make a new reservation",
  invalid:
    "This link is not valid. Please open the link in your email again or contact us.",
  closed: "This reservation can no longer be cancelled online.",
  limited: "Please wait a moment before trying again.",
  failed: "Your reservation could not be cancelled. Please try again.",
};

const du: typeof english = {
  title: "Reservierung stornieren",
  intro:
    "Möchtest Du Deine Reservierung stornieren? Datum und Uhrzeit findest Du in Deiner E-Mail.",
  submit: "Reservierung stornieren",
  busy: "Wird storniert …",
  doneTitle: "Reservierung storniert",
  done: "Deine Reservierung ist storniert. Wir freuen uns, wenn Du ein anderes Mal kommst.",
  again: "Neu reservieren",
  invalid:
    "Dieser Link ist ungültig. Bitte öffne den Link in Deiner E-Mail noch einmal oder melde Dich bei uns.",
  closed: "Diese Reservierung lässt sich online nicht mehr stornieren.",
  limited: "Bitte warte einen Moment, bevor Du es erneut versuchst.",
  failed:
    "Deine Reservierung konnte nicht storniert werden. Bitte versuche es erneut.",
};

const sie: typeof english = {
  ...du,
  intro:
    "Möchten Sie Ihre Reservierung stornieren? Datum und Uhrzeit finden Sie in Ihrer E-Mail.",
  done: "Ihre Reservierung ist storniert. Wir freuen uns, wenn Sie ein anderes Mal kommen.",
  invalid:
    "Dieser Link ist ungültig. Bitte öffnen Sie den Link in Ihrer E-Mail noch einmal oder melden Sie sich bei uns.",
  limited: "Bitte warten Sie einen Moment, bevor Sie es erneut versuchen.",
  failed:
    "Ihre Reservierung konnte nicht storniert werden. Bitte versuchen Sie es erneut.",
};

/** Opening the emailed link never cancels; mail scanners open links too. */
export function ReservationCancel() {
  const { data: settings } = usePublicSettings();
  const formal =
    (settings as { guest_address?: string } | null)?.guest_address === "sie";
  const copy = !platformMode ? english : formal ? sie : du;
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"open" | "busy" | "done">("open");
  const [failure, setFailure] = useState<
    "invalid" | "closed" | "limited" | "failed" | null
  >(null);
  const [reason, setReason] = useState("");
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("token");
    setToken(value ?? "");
    if (!value) setFailure("invalid");
  }, []);

  async function cancel() {
    setState("busy");
    setFailure(null);
    setReason("");
    try {
      const response = await fetch("/api/table-reservations/public/cancel", {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (response.ok) {
        setState("done");
        return;
      }
      if (response.status === 403 || response.status === 409) {
        const problem = (await response.json().catch(() => null)) as {
          detail?: unknown;
        } | null;
        if (platformMode && typeof problem?.detail === "string")
          setReason(problem.detail);
        setFailure("closed");
      } else if (response.status === 404 || response.status === 422)
        setFailure("invalid");
      else setFailure(response.status === 429 ? "limited" : "failed");
    } catch {
      setFailure("failed");
    }
    setState("open");
  }

  const final = failure === "invalid" || failure === "closed";
  return (
    <div className="wrap page-content">
      <div
        className="page-intro"
        role={state === "done" ? "status" : undefined}
      >
        <h1>{state === "done" ? copy.doneTitle : copy.title}</h1>
        {state === "done" ? <p>{copy.done}</p> : !final && <p>{copy.intro}</p>}
        {failure && <p role="alert">{reason || copy[failure]}</p>}
      </div>
      {state === "done" ? (
        <a className="text-link" href="/reservierung">
          {copy.again}
        </a>
      ) : final ? (
        platformMode && (
          <a className="text-link" href="/standorte">
            Standorte und Kontakt
          </a>
        )
      ) : (
        <button
          className="button"
          type="button"
          disabled={!token || state === "busy"}
          onClick={cancel}
        >
          {state === "busy" ? copy.busy : copy.submit}
        </button>
      )}
    </div>
  );
}
