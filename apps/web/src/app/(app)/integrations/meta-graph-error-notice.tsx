import {
  explainMetaGraphError,
  metaGraphErrorCodeLabel,
  metaGraphStepLabels,
  type MetaGraphErrorDetailDto,
} from "@wpptrack/shared";

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Sao_Paulo",
});

export function formatMetaErrorTime(value: string): string {
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? value : dateTimeFormatter.format(date);
}

/** Short chip text for a failed account ("Sem permissão", "Acesso expirado"). */
export function metaGraphErrorLabel(
  detail: MetaGraphErrorDetailDto | null | undefined,
  fallback: string,
): string {
  return detail ? explainMetaGraphError(detail).label : fallback;
}

/**
 * Real Meta error for the owner: what happened and what to do (pt-BR), with
 * the technical detail (code/subcode, step, fbtrace_id, time) one click away.
 * Without a saved detail it falls back to the stored text.
 */
export function MetaGraphErrorNotice({
  detail,
  fallbackText,
  message,
  className = "",
}: {
  detail: MetaGraphErrorDetailDto | null | undefined;
  fallbackText?: string | null;
  /** Replaces the generic "what happened" text (e.g. a BM-level message). */
  message?: string | null;
  className?: string;
}) {
  if (!detail) {
    return fallbackText ? (
      <div className={`meta-sync-error ${className}`.trim()}>
        <strong>{fallbackText}</strong>
      </div>
    ) : null;
  }

  const explanation = explainMetaGraphError(detail);
  const code = metaGraphErrorCodeLabel(detail);
  // The Meta user text is already the main message; here only the technical one.
  const metaText = detail.message;

  return (
    <div className={`meta-sync-error ${className}`.trim()}>
      <strong>{message ?? explanation.message}</strong>
      {message ? null : <p>{explanation.action}</p>}
      <details className="meta-sync-error-detail">
        <summary>Detalhes técnicos</summary>
        <dl>
          {code ? (
            <div>
              <dt>Código / subcódigo</dt>
              <dd>{code}</dd>
            </div>
          ) : null}
          {detail.step ? (
            <div>
              <dt>Etapa</dt>
              <dd>
                {metaGraphStepLabels[detail.step]}
                {detail.endpoint ? <code>{detail.endpoint}</code> : null}
              </dd>
            </div>
          ) : null}
          {metaText ? (
            <div>
              <dt>Mensagem técnica</dt>
              <dd>{metaText}</dd>
            </div>
          ) : null}
          {detail.fbtraceId ? (
            <div>
              <dt>fbtrace_id</dt>
              <dd>
                <code>{detail.fbtraceId}</code>
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Horário</dt>
            <dd>{formatMetaErrorTime(detail.occurredAt)}</dd>
          </div>
        </dl>
      </details>
    </div>
  );
}
