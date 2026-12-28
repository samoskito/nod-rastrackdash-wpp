import type { InboundWebhookPayloadEncryptionService } from "../../inbound-webhook-payload-encryption.service";

// AAD slot of the payload key reserved for the Stevo instance API Key.
const API_KEY_CONTEXT = "stevo-api-key";

export type EncryptedStevoApiKey = {
  stevoApiKeyCiphertext: string;
  stevoApiKeyIv: string;
  stevoApiKeyTag: string;
  stevoApiKeyKeyVersion: number;
};

type StoredStevoApiKey = {
  [Key in keyof EncryptedStevoApiKey]: EncryptedStevoApiKey[Key] | null;
};

export function encryptStevoApiKey(
  encryption: Pick<InboundWebhookPayloadEncryptionService, "encrypt">,
  input: { workspaceId: string; connectionId: string; apiKey: string },
): EncryptedStevoApiKey {
  const encrypted = encryption.encrypt(Buffer.from(input.apiKey, "utf8"), {
    workspaceId: input.workspaceId,
    connectionId: API_KEY_CONTEXT,
    deliveryId: input.connectionId,
  });
  return {
    stevoApiKeyCiphertext: encrypted.encryptedPayload,
    stevoApiKeyIv: encrypted.payloadIv,
    stevoApiKeyTag: encrypted.payloadTag,
    stevoApiKeyKeyVersion: encrypted.encryptionKeyVersion,
  };
}

/** Null when the connection has no API Key or it cannot be decrypted. */
export function decryptStevoApiKey(
  encryption: Pick<InboundWebhookPayloadEncryptionService, "decrypt">,
  connection: StoredStevoApiKey & { id: string; workspaceId: string },
): string | null {
  if (
    !connection.stevoApiKeyCiphertext ||
    !connection.stevoApiKeyIv ||
    !connection.stevoApiKeyTag ||
    connection.stevoApiKeyKeyVersion === null
  ) {
    return null;
  }
  try {
    return encryption
      .decrypt(
        {
          encryptedPayload: connection.stevoApiKeyCiphertext,
          payloadIv: connection.stevoApiKeyIv,
          payloadTag: connection.stevoApiKeyTag,
          encryptionKeyVersion: connection.stevoApiKeyKeyVersion,
        },
        {
          workspaceId: connection.workspaceId,
          connectionId: API_KEY_CONTEXT,
          deliveryId: connection.id,
        },
      )
      .toString("utf8");
  } catch {
    return null;
  }
}
