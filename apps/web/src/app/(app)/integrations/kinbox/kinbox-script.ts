import {
  conversionEventCarriesValue,
  type ConversionEventNameDto,
} from "@wpptrack/shared";

/**
 * Script pronto para a ação de código (JavaScript) da automação do Kinbox.
 * Sem React: testado direto. O nome do evento é o da regra (o servidor usa
 * o evento da regra; `event_name` é só para conferência).
 */

export const KINBOX_WEBHOOK_PLACEHOLDER = "WEBHOOK_RASTRACKDASH";
export const KINBOX_TOKEN_PLACEHOLDER = "API_TOKEN_KINBOX";

/** O evento da regra leva valor: o script consulta a negociação no Kinbox. */
export function kinboxScriptCarriesValue(eventName: string): boolean {
  return conversionEventCarriesValue(eventName as ConversionEventNameDto);
}

const customFieldHelpers = [
  "    function getCustomField(name) {",
  "        const fields = [",
  "            kinbox.conversation?.session?.customFields,",
  "            kinbox.contact?.customFields",
  "        ];",
  "        for (const customFields of fields) {",
  "            if (!customFields) continue;",
  "            const field = customFields[name];",
  "            if (field && field.value !== undefined && field.value !== null) {",
  "                return field.value;",
  "            }",
  "        }",
  '        return "";',
  "    }",
  "",
  "    function asText(value) {",
  '        return value === null || value === undefined ? "" : String(value);',
  "    }",
];

const dealBlock = [
  "    // Identifica a negociação vinculada ao contato",
  "    const dealIds = [...new Set(kinbox.contact?.crmData?.openDeals || [])];",
  "    if (dealIds.length === 0) {",
  '        throw new Error("Nenhuma negociação encontrada.");',
  "    }",
  "    if (dealIds.length > 1) {",
  '        throw new Error("Mais de uma negociação encontrada. Não foi possível identificar a negociação correta.");',
  "    }",
  "    const dealId = dealIds[0];",
  "",
  "    // Consulta a negociação na API da Kinbox",
  "    const { data: deal } = await axios.get(",
  "        `https://platform.kinbox.com.br/v1/deals/${dealId}`,",
  "        { headers: { Authorization: `Bearer ${token}` } }",
  "    );",
  "",
  "    // Recupera o valor nativo da negociação",
  "    const rawValue = deal.value;",
  '    if (rawValue === null || rawValue === undefined || String(rawValue).trim() === "") {',
  '        throw new Error("Valor da negociação não encontrado.");',
  "    }",
  "    const numericValue = Number(rawValue);",
  "    if (!Number.isFinite(numericValue) || numericValue < 0) {",
  '        throw new Error("Valor da negociação inválido.");',
  "    }",
  "",
];

const nameBlock = [
  "    // Separa nome e sobrenome",
  '    const nameParts = (kinbox.contact.name || "").trim().split(/\\s+/);',
  '    const firstName = nameParts.shift() || "";',
  '    const lastName = nameParts.join(" ");',
  "",
];

/**
 * @param webhookUrl URL recém-gerada da regra (aparece uma vez). Sem ela, o
 * script sai com o marcador WEBHOOK_RASTRACKDASH para a pessoa trocar.
 */
export function buildKinboxScript(
  eventName: string,
  webhookUrl?: string | null,
): string {
  const withValue = kinboxScriptCarriesValue(eventName);
  const webhook = webhookUrl
    ? JSON.stringify(webhookUrl)
    : `"${KINBOX_WEBHOOK_PLACEHOLDER}"`;
  const payloadFields = [
    `        event_name: ${JSON.stringify(eventName)},`,
    '        email: kinbox.contact.email || "",',
    '        phone: kinbox.contact.phone || "",',
    '        lead_id: asText(getCustomField("lead_id") || kinbox.contact.id),',
    "        firstName,",
    ...(withValue
      ? [
          "        lastName,",
          '        currency: asText(getCustomField("currency") || "BRL"),',
          "        value: numericValue",
        ]
      : ["        lastName"]),
  ];

  return [
    "async function run(kinbox) {",
    `    const webhook = ${webhook};`,
    ...(withValue ? [`    const token = "${KINBOX_TOKEN_PLACEHOLDER}";`] : []),
    "",
    ...customFieldHelpers,
    "",
    ...(withValue ? dealBlock : []),
    ...nameBlock,
    "    // Monta o payload de conversão",
    "    const payload = {",
    ...payloadFields,
    "    };",
    "",
    "    // Envia a conversão para o Rastrack",
    "    const { data } = await axios.post(webhook, payload);",
    "    return data;",
    "}",
    "",
  ].join("\n");
}
