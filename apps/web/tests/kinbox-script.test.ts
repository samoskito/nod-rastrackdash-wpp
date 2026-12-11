// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildKinboxScript,
  kinboxScriptCarriesValue,
} from "../src/app/(app)/integrations/kinbox/kinbox-script";
import { KinboxScriptGuide } from "../src/app/(app)/integrations/kinbox/kinbox-script-guide";

afterEach(() => cleanup());

const url = "https://api.exemplo.com/v1/inbound/kinbox/abc123";

/** The script must parse as JavaScript (compiles, never runs). */
function parses(script: string): boolean {
  new Function(`return (${script});`);
  return true;
}

describe("buildKinboxScript", () => {
  it("event with value: deal lookup, token, value and currency", () => {
    const script = buildKinboxScript("Purchase");
    expect(script).toContain('const webhook = "WEBHOOK_RASTRACKDASH";');
    expect(script).toContain('const token = "API_TOKEN_KINBOX";');
    expect(script).toContain('event_name: "Purchase",');
    expect(script).toContain("platform.kinbox.com.br/v1/deals/${dealId}");
    expect(script).toContain("        lastName,\n        currency:");
    expect(script).toContain("        value: numericValue\n    };");
    expect(parses(script)).toBe(true);
  });

  it("event without value: no deal, token, value or currency", () => {
    expect(kinboxScriptCarriesValue("QualifiedLead")).toBe(false);
    const script = buildKinboxScript("QualifiedLead");
    expect(script).toContain('event_name: "QualifiedLead",');
    expect(script).toContain("        lastName\n    };");
    for (const absent of [
      "API_TOKEN_KINBOX",
      "deals/",
      "numericValue",
      "currency",
      "token",
    ]) {
      expect(script).not.toContain(absent);
    }
    expect(script).toContain('"WEBHOOK_RASTRACKDASH"');
    expect(parses(script)).toBe(true);
  });

  it("fills the webhook with the fresh URL instead of the placeholder", () => {
    const script = buildKinboxScript("Purchase", url);
    expect(script).toContain(`const webhook = "${url}";`);
    expect(script).not.toContain("WEBHOOK_RASTRACKDASH");
    expect(script).toContain("API_TOKEN_KINBOX");
    expect(parses(script)).toBe(true);
  });
});

describe("KinboxScriptGuide", () => {
  it("shows the token step and the placeholder hint for a value event", () => {
    render(createElement(KinboxScriptGuide, { eventName: "Purchase" }));
    expect(screen.getAllByText("API_TOKEN_KINBOX").length).toBeGreaterThan(0);
    expect(screen.getByText(/se perdeu, use/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copiar script/ })).toBeTruthy();
  });

  it("omits the token step without value and fills the URL when fresh", () => {
    render(
      createElement(KinboxScriptGuide, {
        eventName: "QualifiedLead",
        webhookUrl: url,
      }),
    );
    expect(screen.queryByText("API_TOKEN_KINBOX")).toBeNull();
    expect(
      screen.getByLabelText("Script para colar no Kinbox").textContent,
    ).toContain(url);
    expect(screen.getByText(/já está no script/)).toBeTruthy();
  });

  it("hub example (no rule yet) never tells to regenerate a URL", () => {
    render(
      createElement(KinboxScriptGuide, { eventName: "Purchase", forRule: false }),
    );
    expect(screen.queryByText(/Gerar novo endereço/)).toBeNull();
    expect(screen.getByText(/que você criar em Conversões/)).toBeTruthy();
  });
});
