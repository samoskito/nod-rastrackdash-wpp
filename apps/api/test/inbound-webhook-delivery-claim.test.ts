import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { InboundWebhookObservationService } from "../src/inbound-webhooks/inbound-webhook-observation.service";

const input = { deliveryId: "d1", connectionId: "c1", workspaceId: "w1" };

/** One stored delivery; `onFirstLoad` is a concurrent write after the load. */
function harness(onFirstLoad: (row: any) => void) {
  const row: any = {
    id: "d1",
    connectionId: "c1",
    workspaceId: "w1",
    provider: "stevo",
    status: "pending",
    updatedAt: new Date("2026-12-14T14:00:00.000Z"),
    connection: {
      provider: "stevo",
      parserRelease: { version: "v1", status: "certified" },
    },
  };
  let loads = 0;
  const updateMany = vi.fn(async ({ where, data }: any) => {
    if (
      where.updatedAt.getTime() !== row.updatedAt.getTime() ||
      !where.status.in.includes(row.status)
    )
      return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  });
  const service: any = new InboundWebhookObservationService(
    { inboundWebhookDelivery: { updateMany } } as never,
    {} as never,
    { resolve: () => ({ provider: "stevo" }) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  service.loadDelivery = vi.fn(async () => {
    const loaded = { ...row };
    if (++loads === 1) onFirstLoad(row);
    return loaded;
  });
  service.validateLoadedContext = vi.fn();
  service.revalidateConnection = vi.fn(async () => undefined);
  service.parseEncryptedPayload = vi.fn(async () => ({
    error: null,
    classification: "ignored_no_ctwa",
    events: [],
  }));
  service.validateParserResult = vi.fn();
  service.persistResult = vi.fn(async () => ({
    createdEventCount: 0,
    routableChannelIds: [],
  }));
  service.prepareProductionDelivery = vi.fn(async () => undefined);
  service.prepareProviderConversions = vi.fn(async () => undefined);
  service.recordDiagnostic = vi.fn(async () => undefined);
  return { service, row, updateMany };
}

const touch = (row: any, status: string) => {
  row.status = status;
  row.updatedAt = new Date(row.updatedAt.getTime() + 5);
};

describe("claim da entrega", () => {
  it("o receptor marca queued entre a leitura e o claim: processa na mesma chamada", async () => {
    const h = harness((row) => touch(row, "queued"));
    await expect(h.service.processDelivery(input)).resolves.toMatchObject({
      status: "processed",
    });
    expect(h.updateMany).toHaveBeenCalledTimes(2);
    expect(h.service.persistResult).toHaveBeenCalledTimes(1);
  });

  it("processing de outro worker: lanca not_claimable e nao toma a mensagem", async () => {
    const h = harness((row) => touch(row, "processing"));
    const owned = h.row.updatedAt.getTime() + 5;
    await expect(h.service.processDelivery(input)).rejects.toMatchObject({
      code: "inbound_webhook_delivery_not_claimable",
    });
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.row.updatedAt.getTime()).toBe(owned);
    expect(h.service.persistResult).not.toHaveBeenCalled();
  });
});
