"use client";

import type { StevoReceivedEventDto } from "@wpptrack/shared";
import { Eye, RefreshCw, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime } from "../../../lib/date-time";
import { normalizeSearchText } from "../../../lib/search-text";
import type {
  InboundWebhookActionResult,
  StevoEventPayloadResult,
  StevoEventsResult,
} from "./inbound-webhook-actions";

export type StevoEventsActions = {
  load: (connectionId: string) => Promise<StevoEventsResult>;
  loadPayload: (
    connectionId: string,
    deliveryId: string,
  ) => Promise<StevoEventPayloadResult>;
  erase: (
    connectionId: string,
    deliveryId: string,
  ) => Promise<InboundWebhookActionResult>;
};

type PayloadState =
  | "loading"
  | { payload: unknown; message: string | null };

/**
 * Stevo connection: the latest events received on its URL (read on open, so a
 * closed connection costs nothing). The owner sees what arrived, reads the
 * stored data (keys already masked by the API) and erases it. Nothing here
 * leaves the platform.
 */
export function StevoReceivedEvents({
  connectionId,
  canManage,
  actions,
}: {
  connectionId: string;
  canManage: boolean;
  actions: StevoEventsActions;
}) {
  const [items, setItems] = useState<StevoReceivedEventDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [payloads, setPayloads] = useState<Record<string, PayloadState>>({});
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [erasingId, setErasingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await actions.load(connectionId);
    if (result.ok) {
      setItems(result.data.items);
    } else {
      setError(result.message);
    }
    setLoading(false);
  }, [actions, connectionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const needle = normalizeSearchText(query);
    if (!items || !needle) {
      return items ?? [];
    }
    return items.filter((item) =>
      normalizeSearchText(`${item.outcome} ${item.eventType ?? ""}`).includes(
        needle,
      ),
    );
  }, [items, query]);

  async function togglePayload(deliveryId: string) {
    if (payloads[deliveryId] && payloads[deliveryId] !== "loading") {
      setPayloads(({ [deliveryId]: _closed, ...rest }) => rest);
      return;
    }
    setPayloads((current) => ({ ...current, [deliveryId]: "loading" }));
    const result = await actions.loadPayload(connectionId, deliveryId);
    if (!result.ok) {
      setError(result.message);
      setPayloads(({ [deliveryId]: _failed, ...rest }) => rest);
      return;
    }
    setPayloads((current) => ({
      ...current,
      [deliveryId]: {
        payload: result.data.payload,
        message: result.data.message,
      },
    }));
  }

  async function erase(deliveryId: string) {
    setErasingId(deliveryId);
    const result = await actions.erase(connectionId, deliveryId);
    if (result.ok) {
      setItems((current) =>
        current ? current.filter((item) => item.deliveryId !== deliveryId) : current,
      );
      setPayloads(({ [deliveryId]: _erased, ...rest }) => rest);
      setError(null);
    } else {
      setError(result.message);
    }
    setConfirmingId(null);
    setErasingId(null);
  }

  return (
    <section className="conversion-received stevo-received-events">
      <div className="conversion-received-toolbar">
        <div>
          <span className="eyebrow">Eventos recebidos</span>
          <p className="muted">
            Os últimos 100 eventos que chegaram na URL desta conexão.
          </p>
        </div>
        <div className="conversion-received-actions">
          <label className="lead-search-control">
            <span className="sr-only">Buscar nos eventos recebidos</span>
            <Search aria-hidden="true" size={18} strokeWidth={2} />
            <input
              className="filter-control"
              type="search"
              value={query}
              placeholder="Buscar evento"
              autoComplete="off"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          <button
            className="button ghost compact-button"
            type="button"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {loading ? "Atualizando..." : "Atualizar"}
          </button>
        </div>
      </div>

      {error ? (
        <p className="action-note warn" role="alert">
          {error}
        </p>
      ) : null}

      {items === null ? (
        loading ? (
          <p className="muted" role="status">
            Carregando eventos...
          </p>
        ) : null
      ) : visible.length === 0 ? (
        <p className="muted conversion-received-empty">
          {items.length === 0
            ? "Nenhum evento recebido ainda. Confira se a URL está colada nos Webhooks da instância, na Stevo."
            : "Nenhum evento encontrado para essa busca."}
        </p>
      ) : (
        <ul
          className="conversion-executions-list conversion-received-list"
          role="list"
          aria-label="Eventos recebidos da Stevo"
        >
          {visible.map((item) => {
            const payload = payloads[item.deliveryId];
            const when = formatDateTime(item.receivedAt, {
              dateStyle: "short",
              timeStyle: "medium",
            });

            return (
              <li key={item.deliveryId}>
                <div className="conversion-executions-head">
                  <span className="status-chip">
                    {item.eventType ?? "Evento"}
                  </span>
                  <time dateTime={item.receivedAt}>{when}</time>
                </div>
                <p>
                  <strong>{item.outcome}</strong>
                </p>
                <div className="conversion-received-row-actions">
                  <button
                    className="button ghost compact-button"
                    type="button"
                    onClick={() => void togglePayload(item.deliveryId)}
                    disabled={payload === "loading"}
                    aria-expanded={payload !== undefined && payload !== "loading"}
                  >
                    <Eye size={14} aria-hidden="true" />
                    {payload === "loading"
                      ? "Carregando..."
                      : payload
                        ? "Ocultar dados"
                        : "Ver dados recebidos"}
                  </button>
                  {canManage && confirmingId !== item.deliveryId ? (
                    <button
                      className="button ghost compact-button"
                      type="button"
                      onClick={() => setConfirmingId(item.deliveryId)}
                      aria-label={`Apagar evento de ${when}`}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Apagar
                    </button>
                  ) : null}
                </div>
                {confirmingId === item.deliveryId ? (
                  <div className="conversion-inline-confirm" role="alert">
                    <p>
                      Apagar os dados deste evento? Ele sai da lista e não dá
                      para desfazer.
                    </p>
                    <div className="conversion-flow-actions">
                      <button
                        className="button"
                        type="button"
                        onClick={() => setConfirmingId(null)}
                        disabled={erasingId !== null}
                      >
                        Cancelar
                      </button>
                      <button
                        className="button primary"
                        type="button"
                        onClick={() => void erase(item.deliveryId)}
                        disabled={erasingId !== null}
                      >
                        {erasingId === item.deliveryId ? "Apagando..." : "Apagar"}
                      </button>
                    </div>
                  </div>
                ) : null}
                {payload && payload !== "loading" ? (
                  <div className="conversion-received-payload">
                    {payload.payload === null ? (
                      <small className="muted">
                        {payload.message ?? "Dados recebidos já apagados."}
                      </small>
                    ) : (
                      <pre
                        className="payload-block"
                        data-presentation-sensitive-field="true"
                      >
                        {JSON.stringify(payload.payload, null, 2)}
                      </pre>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
