"use server";

import type { ReportLinkCreateResultDto } from "@wpptrack/shared";
import { revalidatePath } from "next/cache";
import type { BackofficeActionState } from "../../../components/backoffice-action-form";
import { isApiRequestError, serverApiFetch } from "../../../lib/server-api";

function actionState(
  status: BackofficeActionState["status"],
  message: string,
  extra: Partial<BackofficeActionState> = {},
): BackofficeActionState {
  return { status, message, nonce: Date.now(), ...extra };
}

function errorMessage(error: unknown, fallback: string): string {
  if (isApiRequestError(error) && error.status === 403) {
    return "Somente o dono ou um administrador gerencia links de relatório.";
  }

  if (isApiRequestError(error) && error.status === 400) {
    return error.message || fallback;
  }

  return fallback;
}

/** POST /workspaces/current/report-links. The full URL comes back only here. */
export async function createReportLinkAction(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const expiresOn = String(formData.get("expiresOn") ?? "").trim();
  const maxLookbackDays = Number(formData.get("maxLookbackDays") ?? 90);
  const contactMode =
    formData.get("contactMode") === "full" ? "full" : "masked";

  if (!name || name.length > 80) {
    return actionState("error", "Dê um nome de até 80 caracteres ao link.");
  }

  if (
    !Number.isInteger(maxLookbackDays) ||
    maxLookbackDays < 1 ||
    maxLookbackDays > 365
  ) {
    return actionState("error", "Dias para trás: de 1 a 365.");
  }

  if (password && password.length < 4) {
    return actionState("error", "A senha precisa ter pelo menos 4 caracteres.");
  }

  let expiresAt: string | undefined;

  if (expiresOn) {
    // Valid through the end of the chosen day (Brasilia time, UTC-3).
    const parsed = new Date(`${expiresOn}T23:59:59-03:00`);

    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      return actionState("error", "A validade precisa ser uma data futura.");
    }

    expiresAt = parsed.toISOString();
  }

  try {
    const result = await serverApiFetch<ReportLinkCreateResultDto>(
      "/workspaces/current/report-links",
      {
        method: "POST",
        body: JSON.stringify({
          name,
          contactMode,
          maxLookbackDays,
          ...(password ? { password } : {}),
          ...(expiresAt ? { expiresAt } : {}),
        }),
      },
    );
    revalidatePath("/settings");

    return actionState(
      "success",
      "Link criado. Copie agora: ele não aparece de novo.",
      { secretToken: result.url },
    );
  } catch (error) {
    return actionState(
      "error",
      errorMessage(error, "Não foi possível criar o link."),
    );
  }
}

/** DELETE /workspaces/current/report-links/:id (revokes, keeps the row). */
export async function revokeReportLinkAction(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  const linkId = String(formData.get("linkId") ?? "").trim();

  if (!linkId || linkId.length > 64) {
    return actionState("error", "Link não identificado.");
  }

  try {
    await serverApiFetch(
      `/workspaces/current/report-links/${encodeURIComponent(linkId)}`,
      { method: "DELETE" },
    );
    revalidatePath("/settings");

    return actionState("success", "Link revogado. Ele para de abrir agora.");
  } catch (error) {
    return actionState(
      "error",
      errorMessage(error, "Não foi possível revogar o link."),
    );
  }
}
