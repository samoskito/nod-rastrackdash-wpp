"use server";

import type { ReportLinkUnlockResultDto } from "@wpptrack/shared";
import { redirect } from "next/navigation";
import {
  isPublicReportTokenShape,
  publicReportFetch,
} from "../../../../lib/public-report-api";
import { isApiRequestError } from "../../../../lib/server-api";

export type UnlockReportState = { error?: string };

/**
 * Password of a report link: the API checks it (5 tries a minute) and
 * answers a 12h ticket that goes in the URL (`?k=`), never in a cookie, so
 * it also works inside the GoHighLevel iframe.
 */
export async function unlockReportLink(
  token: string,
  _previous: UnlockReportState,
  formData: FormData,
): Promise<UnlockReportState> {
  const password = String(formData.get("password") ?? "");

  if (!password.trim()) {
    return { error: "Digite a senha." };
  }

  if (!isPublicReportTokenShape(token)) {
    return { error: "Este link não está mais disponível." };
  }

  let ticket: string;

  try {
    ({ ticket } = await publicReportFetch<ReportLinkUnlockResultDto>(
      { token },
      "/unlock",
      { method: "POST", body: JSON.stringify({ password }) },
    ));
  } catch (error) {
    const status = isApiRequestError(error) ? error.status : 0;

    return {
      error:
        status === 401
          ? "Senha incorreta."
          : status === 429
            ? "Muitas tentativas. Aguarde 1 minuto e tente de novo."
            : status === 404
              ? "Este link não está mais disponível."
              : "Não foi possível abrir o relatório agora. Tente de novo.",
    };
  }

  redirect(`/r/${token}?k=${encodeURIComponent(ticket)}`);
}
