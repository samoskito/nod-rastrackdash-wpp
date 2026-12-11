"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import {
  buildKinboxScript,
  kinboxScriptCarriesValue,
  KINBOX_TOKEN_PLACEHOLDER,
  KINBOX_WEBHOOK_PLACEHOLDER,
} from "./kinbox-script";

/**
 * "Como configurar no Kinbox": o script pronto da ação de código da
 * automação, com "Copiar script" e os campos a trocar. Com `webhookUrl` (a
 * URL recém-gerada, que só aparece uma vez) o script já sai preenchido.
 */
export function KinboxScriptGuide({
  eventName,
  webhookUrl = null,
  forRule = true,
}: {
  eventName: string;
  webhookUrl?: string | null;
  /**
   * false: exemplo na página de Integrações, ainda sem regra (não existe URL
   * para gerar de novo; ela aparece ao criar a regra em Conversões).
   */
  forRule?: boolean;
}) {
  const script = buildKinboxScript(eventName, webhookUrl);
  const withValue = kinboxScriptCarriesValue(eventName);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  function copy() {
    // No clipboard (plain http, old browser): say so, never stay idle.
    try {
      navigator.clipboard.writeText(script).then(
        () => setState("copied"),
        () => setState("failed"),
      );
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="provider-conversion-payload-helper kinbox-script-guide">
      <ol className="integration-steps">
        <li>
          {webhookUrl ? (
            <>
              A URL desta regra já está no script. Ela só aparece agora: copie
              o script antes de sair desta tela.
            </>
          ) : forRule ? (
            <>
              Troque <code>{KINBOX_WEBHOOK_PLACEHOLDER}</code> pela URL desta
              regra. Ela só aparece uma vez: se perdeu, use “Gerar novo endereço”.
            </>
          ) : (
            <>
              Troque <code>{KINBOX_WEBHOOK_PLACEHOLDER}</code> pela URL da regra
              que você criar em Conversões. Ela aparece uma vez, na criação.
            </>
          )}
        </li>
        {withValue ? (
          <li>
            Troque <code>{KINBOX_TOKEN_PLACEHOLDER}</code> por um token da API
            do Kinbox: em Configurações → Integrações → API Token, crie um e
            cole no lugar.
          </li>
        ) : null}
        <li>
          Na automação deste evento no Kinbox, adicione uma ação de código
          (JavaScript) e cole o script.
        </li>
        <li>
          Rode num lead de teste, confira em “Eventos recebidos” e depois
          ative o envio.
        </li>
      </ol>
      <pre
        className="payload-block kinbox-script-block"
        aria-label="Script para colar no Kinbox"
        tabIndex={0}
        data-presentation-sensitive={webhookUrl ? "true" : undefined}
      >
        {script}
      </pre>
      <button className="button subtle" type="button" onClick={copy}>
        {state === "copied" ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
        {state === "copied"
          ? "Copiado"
          : state === "failed"
            ? "Copie manualmente"
            : "Copiar script"}
      </button>
    </div>
  );
}
