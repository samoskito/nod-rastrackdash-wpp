import { boundedString } from "../inbound-webhook-delivery-identity";
import { normalizePhoneIdentity } from "../../../common/phone/phone-identity";
import { isStevoGroupJid, stevoJid, stevoJidPhone } from "./stevo-v1.parser";

/**
 * Etiqueta aplicada/removida numa conversa (whatsmeow
 * `events.LabelAssociationChat`):
 *
 *   type LabelAssociationChat struct {
 *     JID       types.JID
 *     Timestamp time.Time
 *     LabelID   string
 *     Action    *waSyncAction.LabelAssociationAction // { labeled bool }
 *     FromFullSync bool
 *   }
 *
 * Formato documentado pela Stevo (docs.stevo.chat, eventos de webhook):
 *   { jid, remoteJid, number, lid, labelId, timestamp, labeled }
 * O leitor aceita tambem as outras grafias (Go struct, snake_case, protobuf
 * JSON). Quando `jid` chega como @lid, o telefone vem de remoteJid/number.
 */
export type StevoLabelAssociation = {
  labelId: string;
  labeled: boolean;
  /** Telefone da conversa (so JID de usuario; grupo/@lid = null). */
  phone: string | null;
  chatJid: string | null;
  occurredAt: Date | null;
  fromFullSync: boolean;
};

/**
 * Etiqueta criada/editada/apagada (whatsmeow `events.LabelEdit`):
 *   { Timestamp, LabelID, Action: { name, color, deleted, ... }, FromFullSync }
 */
export type StevoLabelEdit = {
  labelId: string;
  name: string | null;
  deleted: boolean;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickValue(
  source: Record<string, unknown> | null,
  keys: readonly string[],
): unknown {
  if (!source) return undefined;
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

function idValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return boundedString(value, 120);
}

function boolValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "add", "added", "labeled", "apply", "applied"].includes(normalized))
      return true;
    if (
      ["false", "remove", "removed", "unlabeled", "delete", "deleted"].includes(
        normalized,
      )
    )
      return false;
  }
  return null;
}

function dateValue(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date =
    typeof value === "number"
      ? new Date(value < 1e12 ? value * 1_000 : value)
      : new Date(value);
  return Number.isFinite(date.getTime()) && date.getFullYear() > 2000
    ? date
    : null;
}

const LABEL_ID_KEYS = ["LabelID", "labelID", "labelId", "label_id", "LabelId"];
const JID_KEYS = ["JID", "jid", "Jid", "chatJid", "ChatJID", "chat", "Chat"];

export function readStevoLabelAssociation(
  data: unknown,
): StevoLabelAssociation | null {
  const root = asRecord(data);
  if (!root) return null;
  // Some wrappers nest the whatsmeow event under data.event / data.Event.
  const body = asRecord(root.event) ?? asRecord(root.Event) ?? root;
  const label = asRecord(body.Label) ?? asRecord(body.label);
  const labelId =
    idValue(pickValue(body, LABEL_ID_KEYS)) ??
    idValue(pickValue(label, ["ID", "id", "Id"]));
  if (!labelId) return null;
  const action = asRecord(body.Action) ?? asRecord(body.action);
  const labeled =
    boolValue(pickValue(action, ["labeled", "Labeled"])) ??
    boolValue(pickValue(body, ["labeled", "Labeled", "type", "Type"])) ??
    boolValue(typeof body.action === "string" ? body.action : undefined) ??
    boolValue(typeof body.Action === "string" ? body.Action : undefined);
  if (labeled === null) return null;
  const jidValue = pickValue(body, JID_KEYS);
  const remoteJid = pickValue(body, ["remoteJid", "RemoteJid"]);
  const group = isStevoGroupJid(jidValue) || isStevoGroupJid(remoteJid);
  const number = boundedString(pickValue(body, ["number", "Number"]), 32);
  return {
    labelId,
    labeled,
    phone: group
      ? null
      : (stevoJidPhone(jidValue) ??
        stevoJidPhone(remoteJid) ??
        (number ? (normalizePhoneIdentity(number) ?? null) : null)),
    chatJid: stevoJid(jidValue),
    occurredAt: dateValue(pickValue(body, ["Timestamp", "timestamp"])),
    fromFullSync:
      boolValue(pickValue(body, ["FromFullSync", "fromFullSync"])) === true,
  };
}

export function readStevoLabelEdit(data: unknown): StevoLabelEdit | null {
  const root = asRecord(data);
  if (!root) return null;
  const body = asRecord(root.event) ?? asRecord(root.Event) ?? root;
  const labelId = idValue(pickValue(body, LABEL_ID_KEYS));
  if (!labelId) return null;
  const action = asRecord(body.Action) ?? asRecord(body.action);
  const name = pickValue(action, ["name", "Name"]) ?? pickValue(body, ["name", "Name"]);
  return {
    labelId,
    name: boundedString(name, 255),
    deleted: boolValue(pickValue(action, ["deleted", "Deleted"])) === true,
  };
}
