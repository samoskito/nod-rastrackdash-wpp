import { describe, expect, it } from "vitest";
import {
  explainMetaGraphError,
  metaGraphErrorCodeLabel,
  metaDataAccessDaysLeft,
} from "@wpptrack/shared";
import {
  metaGraphErrorDetail,
  metaGraphErrorFromPayload,
  metaGraphFailureText,
  metaGraphProviderErrorCode,
  metaGraphStepFromEndpoint,
  sanitizeMetaGraphEndpoint,
} from "../../src/integrations/meta/meta-graph-error";

const tokenError = (subcode?: number) =>
  metaGraphErrorFromPayload(
    {
      error: {
        message: "Error validating access token",
        type: "OAuthException",
        code: 190,
        ...(subcode ? { error_subcode: subcode } : {}),
        fbtrace_id: "Trace_190",
      },
    },
    400,
    "Meta Graph HTTP 400",
    { endpoint: "/me" },
  );

describe("Meta Graph error detail", () => {
  it("keeps code, subcode, type, user title/message, fbtrace_id and the call without the token", () => {
    const error = metaGraphErrorFromPayload(
      {
        error: {
          message: "Invalid parameter",
          type: "OAuthException",
          code: 100,
          error_subcode: 33,
          error_user_title: "Objeto indisponível",
          error_user_msg: "Token EAABverySecretToken12345 sem acesso",
          fbtrace_id: "AbC_123-x",
        },
      },
      400,
      "Meta Graph HTTP 400",
      {
        endpoint:
          "https://graph.facebook.com/v21.0/act_9/ads?fields=id&access_token=EAABverySecretToken12345",
      },
    );
    const detail = metaGraphErrorDetail(error, {
      now: new Date("2026-12-03T12:00:00.000Z"),
    });

    expect(detail).toEqual({
      kind: "other",
      code: 100,
      subcode: 33,
      type: "OAuthException",
      httpStatus: 400,
      message: "Invalid parameter",
      userTitle: "Objeto indisponível",
      userMessage: "Token [oculto] sem acesso",
      fbtraceId: "AbC_123-x",
      step: "ads",
      endpoint: "/act_9/ads",
      occurredAt: "2026-12-03T12:00:00.000Z",
    });
    expect(JSON.stringify(detail)).not.toContain("EAABverySecret");
    expect(metaGraphProviderErrorCode(detail)).toBe("100/33");
  });

  it("returns null for errors that did not come from the Graph API", () => {
    expect(metaGraphErrorDetail(new Error("boom"))).toBeNull();
    expect(metaGraphFailureText(null, "texto antigo")).toBe("texto antigo");
  });

  it("names the sync step from the endpoint", () => {
    expect(metaGraphStepFromEndpoint("/act_1/insights")).toBe("insights");
    expect(metaGraphStepFromEndpoint("/act_1/insights?level=ad&async=1")).toBe(
      "report_run",
    );
    expect(metaGraphStepFromEndpoint("/act_1/ads")).toBe("ads");
    expect(metaGraphStepFromEndpoint("/act_1/adsets")).toBe("adsets");
    expect(metaGraphStepFromEndpoint("/act_1/campaigns")).toBe("campaigns");
    expect(metaGraphStepFromEndpoint("/creative-thumbnails")).toBe("creatives");
    expect(metaGraphStepFromEndpoint("/me")).toBe("token");
    expect(metaGraphStepFromEndpoint("/act_1")).toBe("account");
    expect(sanitizeMetaGraphEndpoint("https://graph.facebook.com/v23.0/")).toBe(
      null,
    );
  });

  it("classifies kinds: credential, account, rate limit, transient", () => {
    expect(metaGraphErrorDetail(tokenError(463))?.kind).toBe("credential");
    expect(
      metaGraphErrorDetail(
        metaGraphErrorFromPayload({ error: { code: 200 } }, 403, "x"),
      )?.kind,
    ).toBe("account");
    expect(
      metaGraphErrorDetail(
        metaGraphErrorFromPayload({ error: { code: 17 } }, 400, "x"),
      )?.kind,
    ).toBe("rate_limited");
    expect(
      metaGraphErrorDetail(metaGraphErrorFromPayload({}, 503, "x"))?.kind,
    ).toBe("transient");
  });
});

describe("190 subcodes in pt-BR", () => {
  const explain = (subcode: number | null) =>
    explainMetaGraphError({
      kind: "credential",
      code: 190,
      subcode,
      httpStatus: 400,
    });

  it.each([
    [463, "Acesso expirado", "expirou"],
    [467, "Acesso expirado", "não vale mais"],
    [460, "Senha trocada", "senha do Facebook foi trocada"],
    [458, "App removido", "removeu o RastrackDash"],
    [492, "Sessão inválida", "encerrou a sessão"],
    [464, "Usuário não confirmado", "não foi confirmada"],
  ])("subcode %i", (subcode, label, text) => {
    const explanation = explain(subcode);

    expect(explanation.label).toBe(label);
    expect(explanation.message).toContain(text);
    expect(explanation.reconnect).toBe(true);
  });

  it("falls back to a generic reconnect for an unknown subcode", () => {
    expect(explain(null)).toMatchObject({
      label: "Reconectar",
      reconnect: true,
    });
  });

  it("uses the subcode text when a dead token blocks the sync", () => {
    expect(
      metaGraphFailureText(metaGraphErrorDetail(tokenError(460)), "x"),
    ).toContain("A senha do Facebook foi trocada");
  });

  it("does not ask to reconnect for limits, instability or Invalid parameter", () => {
    for (const detail of [
      {
        kind: "rate_limited" as const,
        code: 17,
        subcode: null,
        httpStatus: 400,
      },
      { kind: "transient" as const, code: 2, subcode: null, httpStatus: 500 },
      { kind: "other" as const, code: 100, subcode: null, httpStatus: 400 },
    ]) {
      expect(explainMetaGraphError(detail).reconnect).toBe(false);
    }
  });

  it("labels the code and counts the days of data access left", () => {
    expect(metaGraphErrorCodeLabel({ code: 190, subcode: 463 })).toBe(
      "190 / 463",
    );
    expect(metaGraphErrorCodeLabel({ code: null, subcode: null })).toBeNull();
    expect(
      metaDataAccessDaysLeft(
        "2026-12-10T12:00:00.000Z",
        new Date("2026-12-03T12:00:00.000Z"),
      ),
    ).toBe(7);
    expect(metaDataAccessDaysLeft(null)).toBeNull();
  });
});

describe("Meta user text and disabled accounts", () => {
  const base = {
    kind: "account" as const,
    code: 100,
    subcode: null,
    httpStatus: 400,
  };
  const disabledAction =
    "Resolva no Gerenciador de Anúncios (Qualidade da conta); depois clique em Testar.";

  it("shows the Meta title and message instead of the generic text, keeping our action", () => {
    const explanation = explainMetaGraphError({
      ...base,
      code: 200,
      message: "(#200) Requires ads_read permission",
      userTitle: "Permissão necessária",
      userMessage: "Peça ao administrador da conta para liberar o acesso.",
    });

    expect(explanation.message).toBe(
      "Permissão necessária: Peça ao administrador da conta para liberar o acesso.",
    );
    expect(explanation.label).toBe("Sem permissão");
    expect(explanation.action).toContain("clique em Testar");
  });

  it("keeps the generic text when Meta sends no user message", () => {
    expect(
      explainMetaGraphError({
        ...base,
        code: 200,
        message: "(#200) Permissions error",
      }).message,
    ).toContain("não tem permissão para ler esta conta");
  });

  it("names a disabled ad account with the Meta text and how to solve it", () => {
    const explanation = explainMetaGraphError({
      ...base,
      message: "(#100) The ad account was disabled for policy reasons.",
      userTitle: "Conta de anúncios desativada",
      userMessage:
        "A conta de anúncios foi desativada por violar as políticas de publicidade.",
    });

    expect(explanation).toMatchObject({
      label: "Conta desativada",
      action: disabledAction,
      reconnect: false,
    });
    expect(explanation.message).toBe(
      "Conta de anúncios desativada: A conta de anúncios foi desativada por violar as políticas de publicidade.",
    );
  });

  it.each([
    "Ad account is disabled",
    "Invalid account_status for this request",
  ])("detects a disabled account by the technical text: %s", (message) => {
    expect(
      explainMetaGraphError({ ...base, kind: "other", message }),
    ).toMatchObject({
      label: "Conta desativada",
      message: "A Meta desativou esta conta de anúncios.",
      action: disabledAction,
    });
  });

  it("detects it by the pt-BR user title too", () => {
    expect(
      explainMetaGraphError({ ...base, userTitle: "Conta desabilitada" }).label,
    ).toBe("Conta desativada");
  });

  it("still treats a dead login as reconnect even if the text says disabled", () => {
    expect(
      explainMetaGraphError({
        kind: "credential",
        code: 190,
        subcode: 460,
        httpStatus: 400,
        message: "Session invalidated because the user disabled the app",
      }).label,
    ).toBe("Senha trocada");
  });
});
