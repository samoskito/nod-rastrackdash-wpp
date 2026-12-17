"use client";

import { LockKeyhole } from "lucide-react";
import { useActionState } from "react";
import { unlockReportLink, type UnlockReportState } from "./actions";

/** Password screen of a protected report link (platform field pattern). */
export function ReportPasswordForm({
  token,
  expired,
}: {
  token: string;
  /** The URL had a ticket that is no longer valid (12h or new password). */
  expired: boolean;
}) {
  const [state, formAction, pending] = useActionState<
    UnlockReportState,
    FormData
  >(unlockReportLink.bind(null, token), {});

  return (
    <section
      className="surface-panel public-report-lock"
      aria-labelledby="public-report-lock-title"
    >
      <span className="settings-automation-icon" aria-hidden="true">
        <LockKeyhole size={18} />
      </span>
      <div className="public-report-lock-copy">
        <span className="eyebrow">Relatório protegido</span>
        <h1 id="public-report-lock-title">Digite a senha</h1>
        <p className="muted">
          {expired
            ? "O acesso expirou. Digite a senha de novo para continuar."
            : "Quem compartilhou este relatório definiu uma senha."}
        </p>
      </div>
      <form
        action={formAction}
        className="provider-conversion-builder report-link-form public-report-lock-form"
      >
        <label className="conversion-field">
          <span className="field-label">Senha</span>
          <input
            name="password"
            type="password"
            autoComplete="off"
            maxLength={72}
            required
            autoFocus
            disabled={pending}
            aria-invalid={state.error ? "true" : undefined}
            aria-describedby={state.error ? "public-report-lock-error" : undefined}
          />
        </label>
        {state.error ? (
          <p
            className="form-error form-status"
            id="public-report-lock-error"
            role="alert"
          >
            {state.error}
          </p>
        ) : null}
        <button className="button primary" type="submit" disabled={pending}>
          {pending ? "Abrindo..." : "Abrir relatório"}
        </button>
      </form>
    </section>
  );
}
