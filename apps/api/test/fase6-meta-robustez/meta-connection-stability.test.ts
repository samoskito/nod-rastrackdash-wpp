/**
 * Porte do SaaS #342 (estabilidade da conexão Meta) para a edição do aluno:
 * - revalidação depois de um novo login/troca de token, sem derrubar BMs;
 * - "Testar" só derruba a BM quando /me confirma credencial morta (190/102);
 * - troca de token nunca bloqueada e com aviso de outro usuário do Facebook;
 * - login PalmUP com outro usuário do Facebook avisa, sem bloquear.
 */
import { describe, expect, it, vi } from "vitest";
import { metaGraphErrorFromPayload } from "../../src/integrations/meta/meta-graph-error";
import { MetaManualConnectionsService } from "../../src/integrations/meta/meta-manual-connections.service";
import { revalidateMetaBusinessConnectionsAfterLogin } from "../../src/integrations/meta/meta-relogin-revalidation";

const NOW = new Date("2026-12-04T12:00:00.000Z");

function graphError(
  code: number,
  extra: Record<string, unknown> = {},
  httpStatus = 400,
) {
  return metaGraphErrorFromPayload(
    {
      error: {
        message: `Meta error ${code}`,
        type: "OAuthException",
        code,
        fbtrace_id: "TraceAbc123",
        ...extra,
      },
    },
    httpStatus,
    `Meta Graph HTTP ${httpStatus}`,
    { endpoint: "/act_1?access_token=EAABsecretTokenValue123" },
  );
}

function revalidationPrisma(input: {
  connections: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
}) {
  return {
    metaBusinessConnection: {
      findMany: vi.fn(async () => input.connections),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    metaReportingAccount: {
      findMany: vi.fn(async () => input.accounts),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
}

const twoAccounts = [
  {
    id: "reporting_1",
    adAccountId: "act_1",
    adAccountName: "Conta 1",
    businessConnectionId: "bm_conn_1",
  },
  {
    id: "reporting_2",
    adAccountId: "act_2",
    adAccountName: "Conta 2",
    businessConnectionId: "bm_conn_1",
  },
];
const oneBm = [
  {
    id: "bm_conn_1",
    businessManagerId: "111",
    businessManagerName: "BM Loja",
    status: "validation_required",
  },
];
const input = {
  workspaceId: "workspace_1",
  credentialId: "credential_1",
  accessToken: "EAABnewTokenValue123456",
  userName: "Maria",
  now: NOW,
};

describe("revalidação depois de um novo login (sem derrubar BMs)", () => {
  it("mantém tudo ativo quando o novo token lê todas as contas", async () => {
    const prisma = revalidationPrisma({
      connections: oneBm,
      accounts: twoAccounts,
    });
    const adapter = {
      listAccessibleAdAccountIds: vi.fn(
        async () => new Set(["act_1", "act_2"]),
      ),
      getAdAccount: vi.fn(),
    };

    const result = await revalidateMetaBusinessConnectionsAfterLogin(
      { prisma: prisma as never, adapter: adapter as never },
      input,
    );

    expect(result).toEqual({
      checked: true,
      lostAccounts: [],
      lostBusinesses: [],
    });
    expect(adapter.getAdAccount).not.toHaveBeenCalled();
    expect(prisma.metaReportingAccount.updateMany).not.toHaveBeenCalled();
    // A BM que estava esperando validação volta a ativa.
    expect(prisma.metaBusinessConnection.updateMany).toHaveBeenCalledWith({
      where: { id: "bm_conn_1", workspaceId: "workspace_1" },
      data: expect.objectContaining({
        status: "active",
        validationError: null,
      }),
    });
  });

  it("marca só a conta sem acesso e mantém a BM", async () => {
    const prisma = revalidationPrisma({
      connections: [{ ...oneBm[0], status: "active" }],
      accounts: twoAccounts,
    });
    const adapter = {
      listAccessibleAdAccountIds: vi.fn(async () => new Set(["act_1"])),
      getAdAccount: vi.fn(async () => {
        throw graphError(100, { error_subcode: 33 });
      }),
    };

    const result = await revalidateMetaBusinessConnectionsAfterLogin(
      { prisma: prisma as never, adapter: adapter as never },
      input,
    );

    expect(result).toMatchObject({
      checked: true,
      lostAccounts: [{ adAccountId: "act_2", adAccountName: "Conta 2" }],
      lostBusinesses: [],
    });
    expect(prisma.metaReportingAccount.updateMany).toHaveBeenCalledWith({
      where: {
        workspaceId: "workspace_1",
        id: { in: ["reporting_2"] },
        reportingSyncBlockedAt: null,
      },
      data: expect.objectContaining({
        reportingSyncBlockReason: "relogin_no_access",
        syncStatus: "error",
      }),
    });
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalled();
  });

  it("só derruba a BM quando nenhuma conta dela fica acessível", async () => {
    const prisma = revalidationPrisma({
      connections: [{ ...oneBm[0], status: "active" }],
      accounts: twoAccounts,
    });
    const adapter = {
      listAccessibleAdAccountIds: vi.fn(async () => new Set<string>()),
      getAdAccount: vi.fn(async () => {
        throw graphError(100, { error_subcode: 33 });
      }),
    };

    const result = await revalidateMetaBusinessConnectionsAfterLogin(
      { prisma: prisma as never, adapter: adapter as never },
      input,
    );

    expect(result.lostBusinesses).toEqual([
      { businessManagerId: "111", businessManagerName: "BM Loja" },
    ]);
    expect(prisma.metaBusinessConnection.updateMany).toHaveBeenCalledWith({
      where: { id: "bm_conn_1", workspaceId: "workspace_1" },
      data: expect.objectContaining({
        status: "validation_required",
        validationError: expect.stringContaining("Maria"),
      }),
    });
  });

  it("não muda nada quando a Meta não responde", async () => {
    const prisma = revalidationPrisma({
      connections: oneBm,
      accounts: twoAccounts,
    });
    const adapter = {
      listAccessibleAdAccountIds: vi.fn(async () => {
        throw graphError(2, { is_transient: true }, 503);
      }),
      getAdAccount: vi.fn(),
    };

    const result = await revalidateMetaBusinessConnectionsAfterLogin(
      { prisma: prisma as never, adapter: adapter as never },
      input,
    );

    expect(result).toEqual({
      checked: false,
      lostAccounts: [],
      lostBusinesses: [],
    });
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalled();
    expect(prisma.metaReportingAccount.updateMany).not.toHaveBeenCalled();
  });
});

function createManualHarness(adapterOverrides: Record<string, unknown> = {}) {
  const connection = {
    id: "bm_conn_1",
    workspaceId: "workspace_1",
    credentialId: "credential_1",
    businessManagerId: "111",
    businessManagerName: "BM Loja",
    status: "active",
    credential: { id: "credential_1", source: "manual" },
    defaultConversionDestination: { id: "destination_1" },
    reportingAccounts: [
      { id: "reporting_1", adAccountId: "act_1", adAccountName: "Conta 1" },
      { id: "reporting_2", adAccountId: "act_2", adAccountName: "Conta 2" },
    ],
  };
  const credential = {
    id: "credential_1",
    workspaceId: "workspace_1",
    source: "manual",
    label: "Login social PalmUP",
    facebookUserId: "fb_joao",
    facebookUserName: "João",
  };
  const prisma = {
    metaBusinessConnection: {
      findFirst: vi.fn(async () => connection),
      findMany: vi.fn(async () => [
        {
          id: "bm_conn_1",
          businessManagerId: "111",
          businessManagerName: "BM Loja",
          status: "active",
        },
      ]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    metaCredential: {
      findFirst: vi.fn(async () => credential),
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(
        async ({ create }: { create: Record<string, unknown> }) => ({
          id: "credential_new",
          workspaceId: "workspace_1",
          source: "manual",
          fingerprint: "fingerprint_abcdef",
          tokenLast4: "1234",
          tokenType: "system_user",
          scopes: ["ads_read"],
          expiresAt: null,
          status: "pending",
          lastValidatedAt: NOW,
          validationError: null,
          rotatedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
          ...create,
        }),
      ),
      update: vi.fn(async () => credential),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    metaIntegration: { updateMany: vi.fn(async () => ({ count: 0 })) },
    metaReportingAccount: {
      findMany: vi.fn(async () => [
        {
          id: "reporting_1",
          adAccountId: "act_1",
          adAccountName: "Conta 1",
          businessConnectionId: "bm_conn_1",
        },
        {
          id: "reporting_2",
          adAccountId: "act_2",
          adAccountName: "Conta 2",
          businessConnectionId: "bm_conn_1",
        },
      ]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $transaction: vi.fn(async (operations: Array<Promise<unknown>>) =>
      Promise.all(operations),
    ),
  };
  const adapter = {
    getBusiness: vi.fn(async () => ({ id: "111", name: "BM Loja" })),
    getAdAccount: vi.fn(async () => ({ id: "act_1" })),
    probeAccessToken: vi.fn(async () => undefined),
    debugAccessToken: vi.fn(async () => null),
    getTokenProfile: vi.fn(async () => ({
      id: "fb_maria",
      name: "Maria",
      scopes: ["ads_read", "business_management"],
    })),
    listBusinesses: vi.fn(async () => []),
    listAccessibleAdAccountIds: vi.fn(async () => new Set(["act_1", "act_2"])),
    ...adapterOverrides,
  };
  const encryption = {
    encrypt: vi.fn(() => ({
      encryptedAccessToken: "enc",
      tokenIv: "iv",
      tokenTag: "tag",
    })),
    decrypt: vi.fn(() => "EAABstoredTokenValue123456"),
    fingerprint: vi.fn(() => "fingerprint_abcdef"),
    tokenLast4: vi.fn(() => "1234"),
    currentKeyVersion: 1,
  };
  const service = new MetaManualConnectionsService(
    prisma as never,
    adapter as never,
    {} as never,
    encryption as never,
    { META_CONNECTION_MODES: "manual" },
  );
  const internals = service as unknown as Record<string, unknown>;
  internals.recordAudit = vi.fn(async () => undefined);
  internals.validateDestinationAccess = vi.fn(async () => undefined);
  internals.assertLegacyPathAbsent = vi.fn(async () => undefined);
  internals.listConfiguration = vi.fn(async () => ({ ok: true }));

  return { service, prisma, adapter };
}

describe("Testar conexão: só derruba a BM com credencial morta confirmada", () => {
  it("limite de chamadas da Meta: nada muda e o aviso diz isso", async () => {
    const { service, prisma } = createManualHarness({
      getBusiness: vi.fn(async () => {
        throw graphError(17, { message: "User request limit reached" });
      }),
    });

    const result = await service.testBusinessConnection(
      "workspace_1",
      "bm_conn_1",
    );

    expect(result).toMatchObject({ outcome: "transient", status: "active" });
    expect(result.message).toContain("Nada foi alterado");
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalled();
    expect(prisma.metaReportingAccount.updateMany).not.toHaveBeenCalled();
  });

  it("Meta instável (503): nada muda", async () => {
    const { service, prisma } = createManualHarness({
      getBusiness: vi.fn(async () => {
        throw graphError(2, { is_transient: true }, 503);
      }),
    });

    const result = await service.testBusinessConnection(
      "workspace_1",
      "bm_conn_1",
    );

    expect(result.outcome).toBe("transient");
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalled();
  });

  it("conta sem permissão (200): só aquela conta fica marcada", async () => {
    const { service, prisma } = createManualHarness({
      getAdAccount: vi.fn(async ({ adAccountId }: { adAccountId: string }) => {
        if (adAccountId === "act_2") {
          throw graphError(200, {
            message: "Ad account owner has NOT grant ads_read",
          });
        }

        return { id: adAccountId };
      }),
    });

    const result = await service.testBusinessConnection(
      "workspace_1",
      "bm_conn_1",
    );

    expect(result).toMatchObject({
      outcome: "partial",
      status: "active",
      accountIssues: [expect.objectContaining({ adAccountId: "act_2" })],
    });
    expect(prisma.metaReportingAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "reporting_2" }),
        data: expect.objectContaining({
          reportingSyncBlockReason: "test_account_permission",
        }),
      }),
    );
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "validation_required" }),
      }),
    );
  });

  it("190 com /me vivo: a BM continua ativa (resultado parcial)", async () => {
    const { service, prisma, adapter } = createManualHarness({
      getAdAccount: vi.fn(async ({ adAccountId }: { adAccountId: string }) => {
        if (adAccountId === "act_2") {
          throw graphError(190, { error_subcode: 463 });
        }

        return { id: adAccountId };
      }),
    });

    const result = await service.testBusinessConnection(
      "workspace_1",
      "bm_conn_1",
    );

    expect(adapter.probeAccessToken).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: "partial", status: "active" });
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "validation_required" }),
      }),
    );
  });

  it("190/463 confirmado por /me: derruba a BM com o motivo real e sem vazar token", async () => {
    const expired = graphError(190, {
      error_subcode: 463,
      message: "Error validating access token: Session has expired",
    });
    const { service, prisma } = createManualHarness({
      getBusiness: vi.fn(async () => {
        throw expired;
      }),
      probeAccessToken: vi.fn(async () => {
        throw expired;
      }),
    });

    await expect(
      service.testBusinessConnection("workspace_1", "bm_conn_1"),
    ).rejects.toMatchObject({ status: 400 });

    const calls = prisma.metaBusinessConnection.updateMany.mock
      .calls as unknown as Array<[{ data: Record<string, unknown> }]>;
    const write = calls[0]![0];
    expect(write.data).toMatchObject({
      status: "validation_required",
      validationErrorDetail: expect.objectContaining({
        kind: "credential",
        code: 190,
        subcode: 463,
        fbtraceId: "TraceAbc123",
      }),
    });
    expect(String(write.data.validationError)).toMatch(/venceu|expirou/i);
    expect(JSON.stringify(write)).not.toContain("EAABsecret");
  });
});

describe("troca de token: nunca bloqueada e avisa outro usuário do Facebook", () => {
  it("troca com outro usuário: salva o token, marca só a conta perdida e guarda o relatório", async () => {
    const { service, prisma } = createManualHarness({
      listAccessibleAdAccountIds: vi.fn(async () => new Set(["act_1"])),
      getAdAccount: vi.fn(async () => {
        throw graphError(100, { error_subcode: 33 });
      }),
    });

    await expect(
      service.rotateCredential("workspace_1", "credential_1", {
        accessToken: "EAABnewTokenValue123456",
      }),
    ).resolves.toEqual({ ok: true });

    expect(prisma.metaCredential.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "active",
          facebookUserId: "fb_maria",
          facebookUserName: "Maria",
        }),
      }),
    );
    const reportWrite = (
      prisma.metaCredential.update.mock.calls as unknown as Array<
        [{ data: Record<string, unknown> }]
      >
    )
      .map(([args]) => args)
      .find((args) => "reconnectReport" in args.data);
    expect(reportWrite?.data.reconnectReport).toMatchObject({
      changedUser: true,
      previousUserName: "João",
      userName: "Maria",
      checked: true,
      lostAccounts: [{ adAccountId: "act_2", adAccountName: "Conta 2" }],
    });
    // A BM continua: só a conta 2 ficou sem acesso.
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "validation_required" }),
      }),
    );
  });

  it("token morto na troca é recusado sem mexer em nada", async () => {
    const { service, prisma } = createManualHarness({
      getTokenProfile: vi.fn(async () => {
        throw graphError(190, { error_subcode: 460 });
      }),
    });

    await expect(
      service.rotateCredential("workspace_1", "credential_1", {
        accessToken: "EAABnewTokenValue123456",
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.metaCredential.update).not.toHaveBeenCalled();
    expect(prisma.metaBusinessConnection.updateMany).not.toHaveBeenCalled();
  });
});

describe("login PalmUP com outro usuário do Facebook", () => {
  it("avisa quem autorizou as BMs, sem bloquear o login", async () => {
    const { service, prisma } = createManualHarness();

    const discovery = await service.createCredential(
      "workspace_1",
      { label: "Login social PalmUP", accessToken: "EAABnewTokenValue123456" },
      "owner_1",
      { socialLogin: true },
    );

    expect(prisma.metaCredential.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ NOT: { facebookUserId: "fb_maria" } }),
      }),
    );
    expect(discovery.loginWarning).toContain("Maria");
    expect(discovery.loginWarning).toContain("João");
    expect(discovery.credential.facebookUserName).toBe("Maria");
  });

  it("token permanente (sem login social) não procura outro usuário", async () => {
    const { service, prisma } = createManualHarness();

    const discovery = await service.createCredential(
      "workspace_1",
      { label: "Token permanente", accessToken: "EAABnewTokenValue123456" },
      "owner_1",
    );

    expect(prisma.metaCredential.findFirst).not.toHaveBeenCalled();
    expect(discovery.loginWarning).toBeNull();
  });
});
