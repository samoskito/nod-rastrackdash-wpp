import { describe, expect, it } from "vitest";
import {
  metaDataAccessWarning,
  metaReconnectNotice,
} from "../src/app/(app)/integrations/meta-login-notices";

const now = new Date("2026-12-03T12:00:00.000Z");

describe("Meta login notices", () => {
  it("warns 7 days before the data access expires, not before", () => {
    expect(
      metaDataAccessWarning(
        {
          status: "connected",
          dataAccessExpiresAt: "2026-12-10T12:00:00.000Z",
        },
        now,
      ),
    ).toMatchObject({ tone: "warn", title: expect.stringContaining("7 dias") });
    expect(
      metaDataAccessWarning(
        {
          status: "connected",
          dataAccessExpiresAt: "2026-12-11T12:00:00.000Z",
        },
        now,
      ),
    ).toBeNull();
    expect(
      metaDataAccessWarning(
        {
          status: "connected",
          dataAccessExpiresAt: "2026-12-01T12:00:00.000Z",
        },
        now,
      ),
    ).toMatchObject({ tone: "warn", title: expect.stringContaining("venceu") });
    expect(
      metaDataAccessWarning(
        { status: "connected", dataAccessExpiresAt: null },
        now,
      ),
    ).toBeNull();
  });

  // Regra do SaaS pós-PR 344: o aviso dos 90 dias fica só no painel e diz que
  // métricas e conversões continuam (ads_read/ads_management não vencem).
  it("says reports, metrics and conversions keep working, also for a panel credential", () => {
    const warning = metaDataAccessWarning(
      { status: "active", dataAccessExpiresAt: "2026-12-06T12:00:00.000Z" },
      now,
    );

    expect(warning?.title).toContain("BMs e Páginas");
    expect(warning?.message).toContain(
      "Relatórios, métricas e conversões continuam normais",
    );
    expect(warning?.message).not.toMatch(/param até|WhatsApp/);
    const expired = metaDataAccessWarning(
      { status: "active", dataAccessExpiresAt: "2026-12-01T12:00:00.000Z" },
      now,
    );
    expect(expired?.message).toContain("continuam normais");
    expect(
      metaDataAccessWarning(
        {
          status: "validation_required",
          dataAccessExpiresAt: "2026-12-06T12:00:00.000Z",
        },
        now,
      ),
    ).toBeNull();
  });

  it("names the other Facebook user and the accounts left without access", () => {
    const notice = metaReconnectNotice(
      {
        reconnectReport: {
          at: "2026-12-03T10:00:00.000Z",
          previousUserName: "Ana",
          userName: "Bruno",
          changedUser: true,
          checked: true,
          lostAccounts: [
            { adAccountId: "act_1", adAccountName: "Loja Sul" },
            { adAccountId: "act_2", adAccountName: "Loja Norte" },
          ],
          lostBusinesses: [],
        },
      },
      now,
    );

    expect(notice?.title).toBe(
      "Este login é de outra pessoa: Bruno (antes: Ana).",
    );
    expect(notice?.message).toContain(
      "As contas Loja Sul e Loja Norte ficaram sem acesso.",
    );
    expect(notice?.message).toContain("Reconecte com Ana");
  });

  it("stays quiet for the same user with every account reachable or an old report", () => {
    const report = {
      at: "2026-12-03T10:00:00.000Z",
      previousUserName: "Ana",
      userName: "Ana",
      changedUser: false,
      checked: true,
      lostAccounts: [],
      lostBusinesses: [],
    };

    expect(metaReconnectNotice({ reconnectReport: report }, now)).toBeNull();
    expect(
      metaReconnectNotice(
        {
          reconnectReport: {
            ...report,
            at: "2026-11-01T10:00:00.000Z",
            changedUser: true,
          },
        },
        now,
      ),
    ).toBeNull();
    expect(
      metaReconnectNotice(
        { reconnectReport: { ...report, changedUser: true, checked: false } },
        now,
      ),
    ).toBeNull();
  });
});
