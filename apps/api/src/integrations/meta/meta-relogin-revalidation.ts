import type { Prisma } from "@prisma/client";
import type {
  MetaGraphErrorDetailDto,
  MetaReconnectReportDto,
} from "@wpptrack/shared";
import type { PrismaService } from "../../common/prisma/prisma.service";
import type { MetaAdapter } from "./meta.adapter";
import {
  MetaGraphError,
  metaCredentialFatalScope,
  metaGraphFailureText,
} from "./meta-graph-error";
import {
  META_ERROR_DETAIL_CLEAR,
  blockMetaReportingSync,
} from "./meta-reporting-sync-block";

/** Accounts confirmed one by one when /me/adaccounts does not list them. */
const RELOGIN_MAX_ACCOUNT_CONFIRMATIONS = 25;

export type MetaReloginRevalidation = Pick<
  MetaReconnectReportDto,
  "checked" | "lostAccounts" | "lostBusinesses"
>;

/**
 * After a renewed login (social login or token swap): the BMs and accounts
 * the new token reads stay active; accounts it cannot read are marked one by
 * one (reporting breaker + "Sem acesso" in the front). A BM only goes to
 * validation_required when none of its accounts is readable. When Meta does
 * not answer, nothing changes (checked=false). Never touches CAPI/CTWA data.
 */
export async function revalidateMetaBusinessConnectionsAfterLogin(
  deps: {
    prisma: PrismaService;
    adapter?: Pick<MetaAdapter, "listAccessibleAdAccountIds" | "getAdAccount">;
    logger?: { warn(message: string): void };
  },
  input: {
    workspaceId: string;
    credentialId: string;
    accessToken: string;
    userName: string | null;
    now: Date;
  },
): Promise<MetaReloginRevalidation> {
  const unchecked = { checked: false, lostAccounts: [], lostBusinesses: [] };

  const adapter = deps.adapter;

  if (!adapter) {
    return unchecked;
  }

  try {
    const connections = (await deps.prisma.metaBusinessConnection.findMany({
      where: {
        workspaceId: input.workspaceId,
        credentialId: { in: [input.credentialId] },
      },
    })) as Array<{
      id: string;
      businessManagerId: string;
      businessManagerName: string;
      status: string;
    }>;

    if (connections.length === 0) {
      return { checked: true, lostAccounts: [], lostBusinesses: [] };
    }

    const accounts = (await deps.prisma.metaReportingAccount.findMany({
      where: {
        workspaceId: input.workspaceId,
        active: true,
        businessConnectionId: { in: connections.map((item) => item.id) },
      },
    })) as Array<{
      id: string;
      adAccountId: string;
      adAccountName: string;
      businessConnectionId: string | null;
    }>;
    const numericId = (value: string) => value.replace(/^act_/, "");
    const accessible = new Set(
      [
        ...(await adapter.listAccessibleAdAccountIds({
          accessToken: input.accessToken,
        })),
      ].map(numericId),
    );
    const lost = new Set<string>();
    const unknown = new Set<string>();
    let confirmations = 0;

    for (const account of accounts) {
      if (accessible.has(numericId(account.adAccountId))) {
        continue;
      }

      if (confirmations >= RELOGIN_MAX_ACCOUNT_CONFIRMATIONS) {
        unknown.add(account.id);
        continue;
      }

      confirmations += 1;

      try {
        await adapter.getAdAccount({
          accessToken: input.accessToken,
          adAccountId: account.adAccountId,
        });
        accessible.add(numericId(account.adAccountId));
      } catch (error) {
        const missing =
          metaCredentialFatalScope(error) === "account" ||
          (error instanceof MetaGraphError &&
            error.details.code === 100 &&
            error.details.subcode === 33);

        (missing ? lost : unknown).add(account.id);
      }
    }

    const noAccess: MetaGraphErrorDetailDto = {
      kind: "no_access",
      code: null,
      subcode: null,
      type: null,
      httpStatus: null,
      message: null,
      userTitle: null,
      userMessage: null,
      fbtraceId: null,
      step: "account",
      endpoint: null,
      occurredAt: input.now.toISOString(),
    };
    const noAccessText = metaGraphFailureText(noAccess, "");
    const lostAccounts = accounts.filter((account) => lost.has(account.id));

    if (lostAccounts.length > 0) {
      await blockMetaReportingSync(
        deps.prisma,
        {
          workspaceId: input.workspaceId,
          id: { in: lostAccounts.map((account) => account.id) },
        },
        {
          reason: "relogin_no_access",
          message: noAccessText,
          now: input.now,
          detail: noAccess,
        },
      );
    }

    const lostBusinesses: MetaReconnectReportDto["lostBusinesses"] = [];

    for (const connection of connections) {
      if (connection.status === "paused") {
        continue;
      }

      const own = accounts.filter(
        (account) => account.businessConnectionId === connection.id,
      );
      const readable = own.filter(
        (account) => !lost.has(account.id) && !unknown.has(account.id),
      );

      if (own.length > 0 && own.every((account) => lost.has(account.id))) {
        lostBusinesses.push({
          businessManagerId: connection.businessManagerId,
          businessManagerName: connection.businessManagerName,
        });
        await deps.prisma.metaBusinessConnection.updateMany({
          where: { id: connection.id, workspaceId: input.workspaceId },
          data: {
            status: "validation_required",
            lastValidatedAt: input.now,
            validationError: input.userName
              ? `O usuário conectado agora (${input.userName}) não acessa nenhuma conta desta BM. Reconecte com quem tem acesso ou peça acesso no Gerenciador de Negócios.`
              : "O usuário conectado agora não acessa nenhuma conta desta BM. Reconecte com quem tem acesso ou peça acesso no Gerenciador de Negócios.",
            validationErrorDetail: noAccess as Prisma.InputJsonValue,
          },
        });
      } else if (readable.length > 0 && connection.status !== "active") {
        await deps.prisma.metaBusinessConnection.updateMany({
          where: { id: connection.id, workspaceId: input.workspaceId },
          data: {
            status: "active",
            lastValidatedAt: input.now,
            validationError: null,
            validationErrorDetail: META_ERROR_DETAIL_CLEAR,
          },
        });
      }
    }

    return {
      checked: true,
      lostAccounts: lostAccounts.slice(0, 50).map((account) => ({
        adAccountId: account.adAccountId,
        adAccountName: account.adAccountName,
      })),
      lostBusinesses,
    };
  } catch {
    // Meta did not answer (limit, instability): keep every BM as it was.
    deps.logger?.warn("META_OAUTH_RELOGIN_REVALIDATION_SKIPPED");
    return unchecked;
  }
}
