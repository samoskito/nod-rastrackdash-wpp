import type { ReportLinkDto, ReportLinkListDto } from "@wpptrack/shared";
import { Link2 } from "lucide-react";
import { BackofficeActionForm } from "../../../components/backoffice-action-form";
import { ConfirmSubmitButton } from "../../../components/confirm-submit-button";
import { HelpTip } from "../../../components/help-tip";
import { LinkResultActionForm } from "../../../components/link-result-action-form";
import { PendingSubmitButton } from "../../../components/pending-submit-button";
import { formatDateTime } from "../../../lib/date-time";
import { serverApiFetch } from "../../../lib/server-api";
import {
  createReportLinkAction,
  revokeReportLinkAction,
} from "./report-link-actions";

/** GET /workspaces/current/report-links; null when unavailable or not owner/admin. */
export async function getWorkspaceReportLinks(): Promise<ReportLinkListDto | null> {
  try {
    const list = await serverApiFetch<ReportLinkListDto>(
      "/workspaces/current/report-links",
    );

    return list && Array.isArray(list.links) ? list : null;
  } catch {
    return null;
  }
}

const STATUS_LABEL: Record<ReportLinkDto["status"], string> = {
  active: "Ativo",
  expired: "Expirado",
  revoked: "Revogado",
};

function dateLabel(value: string) {
  return formatDateTime(value, { dateStyle: "short", timeStyle: "short" });
}

/**
 * Configuracoes -> Links de relatorio. The API decides who sees it
 * (canManage): workspace owner and admin.
 */
export function ReportLinkSettingsSection({
  list,
  sectionNumber,
}: {
  list: ReportLinkListDto | null;
  sectionNumber: string;
}) {
  if (!list?.canManage) {
    return null;
  }

  const active = list.links.filter((link) => link.status === "active");
  const others = list.links.filter((link) => link.status !== "active");

  return (
    <section
      className="settings-domain-section settings-currency-domain"
      id="configuracao-links-relatorio"
      aria-labelledby="settings-report-links-title"
    >
      <div className="settings-domain-heading">
        <span className="settings-domain-number" aria-hidden="true">
          {sectionNumber}
        </span>
        <div className="settings-domain-title">
          <h2 id="settings-report-links-title">Links de relatório</h2>
          <HelpTip label="Sobre os links de relatório">
            Link público, só de leitura e sem login, para o cliente acompanhar
            os resultados. Você pode revogá-lo a qualquer momento.
          </HelpTip>
        </div>
        <span className="status-chip">
          {active.length === 1 ? "1 link ativo" : `${active.length} links ativos`}
        </span>
      </div>

      <div className="surface-panel currency-settings-panel">
        <div className="currency-settings-block report-link-block">
          <span className="settings-automation-icon" aria-hidden="true">
            <Link2 size={19} />
          </span>
          <div className="currency-settings-copy">
            <span className="eyebrow">Acesso do cliente</span>
            <strong>Criar link</strong>
            <small>O endereço completo aparece uma única vez.</small>
          </div>
          <LinkResultActionForm
            action={createReportLinkAction}
            className="currency-settings-form provider-conversion-builder report-link-form"
            copyLabel="Copiar link"
            linkField="secretToken"
            resetOnSuccess
          >
            <label className="report-link-field">
              <span className="field-label">Nome</span>
              <input
                maxLength={80}
                name="name"
                placeholder="Ex.: Cliente Alfa"
                required
              />
            </label>
            <label className="report-link-field">
              <span className="field-label">Válido até (opcional)</span>
              <input name="expiresOn" type="date" />
            </label>
            <label className="report-link-field">
              <span className="field-label">Senha (opcional)</span>
              <input
                autoComplete="new-password"
                maxLength={72}
                minLength={4}
                name="password"
                type="password"
              />
            </label>
            <label className="report-link-field">
              <span className="field-label">Dias máximos para trás</span>
              <input
                defaultValue={90}
                max={365}
                min={1}
                name="maxLookbackDays"
                required
                type="number"
              />
            </label>
            <label className="report-link-field">
              <span className="field-label">Contato do lead</span>
              <select defaultValue="masked" name="contactMode">
                <option value="masked">Mascarado (padrão)</option>
                <option value="full">Completo</option>
              </select>
            </label>
            <PendingSubmitButton
              className="button primary"
              label="Criar link"
              pendingLabel="Criando..."
            />
          </LinkResultActionForm>
        </div>

        <div className="currency-settings-accounts">
          {list.links.length === 0 ? (
            <p className="muted">Nenhum link criado.</p>
          ) : (
            <div className="table-wrap currency-accounts-table-wrap">
              <table className="currency-accounts-table">
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th>Link</th>
                    <th>Acesso</th>
                    <th>Validade</th>
                    <th>Último uso</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {[...active, ...others].map((link) => (
                    <tr
                      key={link.id}
                      className={link.status === "active" ? undefined : "inactive"}
                    >
                      <td data-label="Nome">
                        <strong>{link.name}</strong>
                      </td>
                      <td data-label="Link">
                        <code>{link.tokenPrefix}…</code>
                      </td>
                      <td data-label="Acesso">
                        {[
                          link.hasPassword ? "Com senha" : "Sem senha",
                          link.contactMode === "full" ? "Completo" : "Mascarado",
                          `${link.maxLookbackDays} d`,
                        ].join(" · ")}
                      </td>
                      <td data-label="Validade">
                        {link.expiresAt ? dateLabel(link.expiresAt) : "Sem validade"}
                      </td>
                      <td data-label="Último uso">
                        {link.lastUsedAt ? dateLabel(link.lastUsedAt) : "Nunca usado"}
                      </td>
                      <td data-label="Situação">
                        {link.status === "active" ? (
                          <BackofficeActionForm action={revokeReportLinkAction}>
                            <input name="linkId" type="hidden" value={link.id} />
                            <ConfirmSubmitButton
                              className="button ghost compact-button"
                              confirmMessage={`Revogar o link "${link.name}"? Quem tem o endereço perde o acesso na hora.`}
                              label="Revogar"
                              pendingLabel="Revogando..."
                            />
                          </BackofficeActionForm>
                        ) : (
                          <span className="status-chip">
                            {STATUS_LABEL[link.status]}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
