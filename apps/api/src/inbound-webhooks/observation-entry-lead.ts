import type { Prisma } from "@prisma/client";
import type { ProviderConversionPaidLeadResolutionDto } from "@wpptrack/shared";
import { hashPhoneIdentityVariants } from "../common/phone/phone-identity";

/**
 * Lead "Em observação" (Stevo): a entrada paga (CTWA) de uma conexão que ainda
 * está em observação aparece em Leads e no CRM como o cliente vai ver em
 * produção, só com o selo. Nada aqui envia à Meta:
 *  - o recibo LeadSubmitted nasce `shadow_observed` (terminal: nenhum worker o
 *    envia e a trava de "uma conversão por lead" o ignora);
 *  - o Lead nasce `observationOnly` e SEM `adId`: nenhuma regra em produção
 *    consegue atribuí-lo; o anúncio fica só no recibo;
 *  - um lead que já existia por produção nunca é alterado.
 * Vale também para a conexão ATIVA quando a entrada não achou rota Meta (o
 * WhatsApp foi conectado antes da Meta): sem isto o lead sumiria do painel.
 */
export const OBSERVATION_LOG_STATUS = "shadow_observed";
export const OBSERVATION_LOG_ERROR_CODE = "observation_only";
export const OBSERVATION_LOG_ERROR_MESSAGE =
  "Conexão em observação: registrado no painel, nada enviado à Meta";
/** Conexão ativa, mas sem Meta para este anúncio: o lead aparece mesmo assim. */
export const META_PENDING_LOG_ERROR_CODE = "meta_route_missing";
export const META_PENDING_LOG_ERROR_MESSAGE =
  "Sem conexão com a Meta para este anúncio: registrado no painel, nada enviado";
export const OBSERVATION_PROCESSING_MODE = "observation";
/** Chave própria: nunca colide com a da produção (`inbound-webhook:`). */
export const OBSERVATION_ENTRY_DEDUPE_PREFIX = "inbound-webhook-observation:";

export function observationEntryDedupeKey(input: {
  connectionId: string;
  dedupeKey: string;
}): string {
  return `${OBSERVATION_ENTRY_DEDUPE_PREFIX}${input.connectionId}:${input.dedupeKey}`;
}

type ObservationLeadClient = Pick<
  Prisma.TransactionClient,
  "inboundWebhookConnection" | "lead" | "conversionEventLog"
>;

/**
 * Lead não enviado do telefone, com o anúncio lido do recibo observado. Quem
 * chama registra a execução sempre como `observed` (nunca vai à fila de envio).
 * Null em qualquer outro caso (fail-closed).
 */
export async function resolveObservationLead(
  client: ObservationLeadClient,
  input: { workspaceId: string; connectionId: string; phone: string },
): Promise<ProviderConversionPaidLeadResolutionDto | null> {
  const phoneHashes = hashPhoneIdentityVariants([input.phone]);
  if (phoneHashes.length === 0) return null;
  const connection = await client.inboundWebhookConnection.findFirst({
    where: {
      id: input.connectionId,
      workspaceId: input.workspaceId,
      status: { in: ["observation", "production"] },
      removedAt: null,
    },
    select: { id: true },
  });
  if (!connection) return null;
  const leads = await client.lead.findMany({
    where: {
      workspaceId: input.workspaceId,
      phoneHash: { in: phoneHashes },
      observationOnly: true,
    },
    select: { id: true, phoneHash: true, ctwaClid: true },
    take: 2,
  });
  const lead = leads.length === 1 ? leads[0] : null;
  const ctwaClid = lead?.ctwaClid?.trim();
  if (!lead || !ctwaClid) return null;
  const entry = await client.conversionEventLog.findFirst({
    where: {
      workspaceId: input.workspaceId,
      leadId: lead.id,
      eventName: "LeadSubmitted",
      status: OBSERVATION_LOG_STATUS,
      adId: { not: null },
      dedupeKey: {
        startsWith: `${OBSERVATION_ENTRY_DEDUPE_PREFIX}${input.connectionId}:`,
      },
    },
    orderBy: { eventOccurredAt: "asc" },
    select: { adId: true },
  });
  const adId = entry?.adId?.trim();
  if (!adId) return null;
  return {
    status: "resolved",
    reasonCode: "paid_lead_resolved",
    lead: {
      id: lead.id,
      phoneHash: lead.phoneHash,
      campaignId: null,
      adSetId: null,
      adId,
      ctwaClid,
    },
  };
}
