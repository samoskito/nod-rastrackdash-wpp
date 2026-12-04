"use client";

import type { MetaAssetsDto, MetaRouteSimulationDto } from "@wpptrack/shared";
import type { FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SearchableSelect } from "../../../components/searchable-select";
import { PresentationMask } from "../../../components/presentation-mask";
import { SubmitButton } from "../../../components/submit-button";
import { routeSimulationMessage } from "./meta-orphan-route-text";
import { MetaRouteSimulationDialog } from "./meta-route-simulation-dialog";
import {
  MetaGraphErrorNotice,
  metaGraphErrorLabel,
} from "./meta-graph-error-notice";

type SaveMetaReportingAccountAction = (
  formData: FormData,
) => void | Promise<void>;
type SetMetaReportingAccountStatusAction = (
  formData: FormData,
) => void | Promise<void>;
type LoadMetaBusinessReportingAssetsAction = (
  businessId: string,
) => Promise<Pick<MetaAssetsDto, "adAccounts">>;

type MetaReportingAccountsFormProps = {
  action: SaveMetaReportingAccountAction;
  assets: MetaAssetsDto;
  loadBusinessAssetsAction: LoadMetaBusinessReportingAssetsAction;
  statusAction: SetMetaReportingAccountStatusAction;
  /** Read-only preview of the leads that deactivating an account would block. */
  simulateDeactivationAction?: (
    reportingAccountId: string,
  ) => Promise<MetaRouteSimulationDto | null>;
};

function firstId<T extends { id: string }>(items: T[]): string {
  return items[0]?.id ?? "";
}

export function metaReportingAccountsForBusiness(
  assets: MetaAssetsDto,
  businessId: string,
) {
  if (!businessId) {
    return [];
  }

  return assets.adAccounts.filter(
    (account) => account.businessId === businessId,
  );
}

function initialBusinessId(assets: MetaAssetsDto): string {
  const selectedBusinessId = assets.selection.businessId;

  return selectedBusinessId &&
    assets.businesses.some((business) => business.id === selectedBusinessId)
    ? selectedBusinessId
    : firstId(assets.businesses);
}

function initialAdAccountId(assets: MetaAssetsDto, businessId: string): string {
  const selected = assets.selection.adAccountId;
  const accounts = metaReportingAccountsForBusiness(assets, businessId);

  return selected && accounts.some((account) => account.id === selected)
    ? selected
    : firstId(accounts);
}

function syncStatusLabel(status: string) {
  const labels: Record<string, string> = {
    pending: "Pendente",
    syncing: "Sincronizando",
    synced: "Sincronizada",
    error: "Erro",
  };

  return labels[status] ?? "Status desconhecido";
}

export function MetaReportingAccountsForm({
  action,
  assets,
  loadBusinessAssetsAction,
  statusAction,
  simulateDeactivationAction,
}: MetaReportingAccountsFormProps) {
  const [pendingDeactivation, setPendingDeactivation] = useState<{
    form: HTMLFormElement;
    message: string;
  } | null>(null);
  const skipSimulationRef = useRef(false);
  const simulatingRef = useRef(false);

  function submitConfirmed(form: HTMLFormElement | undefined) {
    skipSimulationRef.current = true;

    try {
      form?.requestSubmit();
    } finally {
      skipSimulationRef.current = false;
    }
  }

  async function handleStatusSubmit(
    event: FormEvent<HTMLFormElement>,
    account: { id: string; active: boolean },
  ) {
    if (skipSimulationRef.current) {
      skipSimulationRef.current = false;
      return;
    }

    if (!account.active || !simulateDeactivationAction) {
      return;
    }

    event.preventDefault();

    if (simulatingRef.current) {
      return;
    }

    simulatingRef.current = true;
    const form = event.currentTarget;
    let message: string | null = null;

    try {
      const simulation = await simulateDeactivationAction(account.id);
      message = routeSimulationMessage(simulation?.blockedAccounts ?? []);
    } finally {
      simulatingRef.current = false;
    }

    if (message) {
      setPendingDeactivation({ form, message });
      return;
    }

    submitConfirmed(form);
  }

  const [businessId, setBusinessId] = useState(() => initialBusinessId(assets));
  const businessIdRef = useRef(businessId);
  const [availableAdAccounts, setAvailableAdAccounts] = useState(
    () => assets.adAccounts,
  );
  const [isLoadingBusinessAssets, setIsLoadingBusinessAssets] = useState(false);
  const loadSequence = useRef(0);
  const availableAccounts = useMemo(
    () =>
      metaReportingAccountsForBusiness(
        { ...assets, adAccounts: availableAdAccounts },
        businessId,
      ),
    [assets, availableAdAccounts, businessId],
  );
  const [adAccountId, setAdAccountId] = useState(() =>
    initialAdAccountId(assets, initialBusinessId(assets)),
  );
  const selectedBusiness = useMemo(
    () => assets.businesses.find((business) => business.id === businessId),
    [assets.businesses, businessId],
  );
  const selectedAdAccount = useMemo(
    () => availableAccounts.find((account) => account.id === adAccountId),
    [availableAccounts, adAccountId],
  );

  useEffect(() => {
    const currentBusinessId = businessIdRef.current;
    const nextBusinessId = assets.businesses.some(
      (business) => business.id === currentBusinessId,
    )
      ? currentBusinessId
      : initialBusinessId(assets);

    businessIdRef.current = nextBusinessId;
    setBusinessId(nextBusinessId);
    setAvailableAdAccounts(assets.adAccounts);
    setAdAccountId(initialAdAccountId(assets, nextBusinessId));
  }, [assets]);

  async function handleBusinessChange(nextBusinessId: string) {
    const sequence = loadSequence.current + 1;

    loadSequence.current = sequence;
    businessIdRef.current = nextBusinessId;
    setBusinessId(nextBusinessId);
    setAdAccountId("");

    if (!nextBusinessId) {
      setAvailableAdAccounts([]);
      setIsLoadingBusinessAssets(false);
      return;
    }

    setIsLoadingBusinessAssets(true);

    try {
      const nextAssets = await loadBusinessAssetsAction(nextBusinessId);

      if (loadSequence.current !== sequence) {
        return;
      }

      setAvailableAdAccounts(nextAssets.adAccounts);
      setAdAccountId(firstId(nextAssets.adAccounts));
    } catch {
      if (loadSequence.current !== sequence) {
        return;
      }

      setAvailableAdAccounts([]);
    } finally {
      if (loadSequence.current === sequence) {
        setIsLoadingBusinessAssets(false);
      }
    }
  }

  return (
    <>
      <form className="filter-bar" action={action}>
        <input
          type="hidden"
          name="businessName"
          value={selectedBusiness?.name ?? ""}
        />
        <input
          type="hidden"
          name="adAccountName"
          value={selectedAdAccount?.name ?? ""}
        />
        <input
          type="hidden"
          name="currency"
          value={selectedAdAccount?.currency ?? ""}
        />
        <input
          type="hidden"
          name="timezoneName"
          value={selectedAdAccount?.timezoneName ?? ""}
        />
        <SearchableSelect
          name="businessId"
          value={businessId}
          options={assets.businesses.map((business) => ({
            value: business.id,
            label: business.name,
            description: business.id,
          }))}
          onValueChange={handleBusinessChange}
          ariaLabel="Business Manager para relatórios"
          placeholder="Buscar BM"
          presentationPlaceholder="BM oculto"
          disabled={isLoadingBusinessAssets}
          sensitive
        />
        <SearchableSelect
          name="adAccountId"
          value={adAccountId}
          options={availableAccounts.map((account) => ({
            value: account.id,
            label: account.name,
            description: account.id,
          }))}
          onValueChange={setAdAccountId}
          ariaLabel="Conta de anúncio para relatórios"
          placeholder="Buscar conta"
          presentationPlaceholder="Conta oculta"
          disabled={isLoadingBusinessAssets}
          sensitive
        />
        <SubmitButton
          disabled={isLoadingBusinessAssets || !businessId || !adAccountId}
          pendingLabel="Salvando conta..."
          statusText="Adicionando conta aos relatórios."
        >
          {isLoadingBusinessAssets ? "Carregando contas" : "Adicionar conta"}
        </SubmitButton>
      </form>
      <div className="table-wrap meta-reporting-accounts-table">
        <table>
          <thead>
            <tr>
              <th>BM</th>
              <th>Conta</th>
              <th>Moeda / timezone</th>
              <th>Sync</th>
              <th>Status</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            {(assets.reportingAccounts ?? []).length > 0 ? (
              (assets.reportingAccounts ?? []).map((account) => (
                <tr key={account.id}>
                  <td>
                    <strong>
                      <PresentationMask placeholder="Business Manager oculto">
                        {account.businessName}
                      </PresentationMask>
                    </strong>
                    <span>
                      <PresentationMask placeholder="ID oculto">
                        {account.businessId}
                      </PresentationMask>
                    </span>
                  </td>
                  <td>
                    <strong>
                      <PresentationMask placeholder="Conta de anúncios oculta">
                        {account.adAccountName}
                      </PresentationMask>
                    </strong>
                    <span>
                      <PresentationMask placeholder="ID oculto">
                        {account.adAccountId}
                      </PresentationMask>
                    </span>
                  </td>
                  <td>
                    <strong>{account.currency ?? "sem moeda"}</strong>
                    <span>{account.timezoneName ?? "sem timezone"}</span>
                  </td>
                  <td>
                    <span
                      className={`event-chip${account.syncError ? " warn" : ""}`}
                    >
                      {account.syncError
                        ? metaGraphErrorLabel(
                            account.syncErrorDetail,
                            syncStatusLabel(account.syncStatus),
                          )
                        : syncStatusLabel(account.syncStatus)}
                    </span>
                    {account.syncError ? (
                      <MetaGraphErrorNotice
                        detail={account.syncErrorDetail}
                        fallbackText={account.syncError}
                      />
                    ) : null}
                  </td>
                  <td>
                    <span
                      className={`event-chip${account.active ? "" : " warn"}`}
                    >
                      {account.active ? "Ativa" : "Inativa"}
                    </span>
                  </td>
                  <td className="meta-reporting-account-action-cell">
                    <form
                      className="inline-form meta-reporting-account-action"
                      action={statusAction}
                      onSubmit={(event) => void handleStatusSubmit(event, account)}
                    >
                      <input type="hidden" name="id" value={account.id} />
                      <input
                        type="hidden"
                        name="active"
                        value={account.active ? "false" : "true"}
                      />
                      <SubmitButton
                        pendingLabel={
                          account.active ? "Desativando..." : "Ativando..."
                        }
                      >
                        {account.active ? "Desativar" : "Ativar"}
                      </SubmitButton>
                    </form>
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td>
                  <strong>Nenhuma conta configurada</strong>
                  <span>
                    Adicione contas de anúncio para relatórios multi-conta.
                  </span>
                </td>
                <td>sem conta</td>
                <td>sem moeda</td>
                <td>
                  <span className="event-chip warn">pendente</span>
                </td>
                <td>
                  <span className="event-chip warn">inativa</span>
                </td>
                <td>-</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <MetaRouteSimulationDialog
        open={pendingDeactivation !== null}
        title="Desativar esta conta?"
        message={pendingDeactivation?.message ?? ""}
        confirmLabel="Desativar"
        onCancel={() => setPendingDeactivation(null)}
        onConfirm={() => {
          const form = pendingDeactivation?.form;

          setPendingDeactivation(null);
          submitConfirmed(form);
        }}
      />
    </>
  );
}
