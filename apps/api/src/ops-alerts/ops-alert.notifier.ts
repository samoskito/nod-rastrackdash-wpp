import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { RUNTIME_ENV, type RuntimeEnv } from "../common/runtime/runtime.module";
import { StevoApiAdapter } from "../inbound-webhooks/providers/stevo/stevo-api.adapter";

/**
 * Best-effort sender used only for operational notifications. The message
 * leaves from one number of the installation: a Uazapi instance or, without
 * it, a Stevo instance.
 */
@Injectable()
export class OpsAlertNotifier {
  private readonly logger = new Logger(OpsAlertNotifier.name);

  constructor(
    @Optional() @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv = process.env,
    @Optional() @Inject(StevoApiAdapter) private readonly stevo?: StevoApiAdapter,
  ) {}

  /** Whether some number is configured to send the message. */
  isConfigured(): boolean {
    return Boolean(this.uazapi() || this.stevoSender());
  }

  async sendText(phone: string, message: string): Promise<boolean> {
    const number = phone.replace(/\D/g, "");
    if (!number) return false;
    const uazapi = this.uazapi();
    const stevo = this.stevoSender();

    try {
      if (uazapi) {
        const response = await fetch(
          `${uazapi.baseUrl.replace(/\/$/, "")}/send/text`,
          {
            method: "POST",
            headers: { "content-type": "application/json", token: uazapi.token },
            body: JSON.stringify({ number, text: message }),
          },
        );
        return response.ok;
      }
      if (stevo) {
        await stevo.api.sendText(stevo.serverUrl, stevo.apiKey, number, message);
        return true;
      }
      return false;
    } catch {
      this.logger.warn("ops_alert_whatsapp_send_failed");
      return false;
    }
  }

  private uazapi() {
    const baseUrl = this.env.OPS_ALERT_UAZAPI_BASE_URL?.trim();
    const token = this.env.OPS_ALERT_UAZAPI_TOKEN?.trim();
    return baseUrl && token ? { baseUrl, token } : null;
  }

  private stevoSender() {
    const server = this.env.OPS_ALERT_STEVO_SERVER_URL?.trim();
    const apiKey = this.env.OPS_ALERT_STEVO_API_KEY?.trim();
    if (!this.stevo || !server || !apiKey) return null;
    // Same as the connection field: the Stevo panel shows it without https.
    const serverUrl = server.includes("://") ? server : `https://${server}`;
    return { api: this.stevo, serverUrl, apiKey };
  }
}
