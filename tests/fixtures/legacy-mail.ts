// Test-only fixture for the direct sender and its historic immutable payload.
import { createMailProvider, MailDeliveryError, MailUnavailableError, formattedEmail, type MailProvider } from "../../server/mail.ts";

function unavailableMailProvider(message?: string, warningMode?: string): MailProvider {
  return {
    kind: "unavailable",
    async send(mail) {
      if (warningMode) console.warn("Email delivery unavailable; no message was sent.", { provider: warningMode, kind: mail.kind });
      throw new MailUnavailableError(message);
    },
  };
}

export function createMailProviderFromEnvironment(environment: string, settings: NodeJS.ProcessEnv = process.env): MailProvider {
  const provider = settings.EMAIL_PROVIDER?.trim().toLowerCase();
  if (!provider) return environment === "production" ? unavailableMailProvider(undefined, "unset") : createMailProvider(environment);
  if (provider === "console") return environment === "production" ? unavailableMailProvider(undefined, "console") : createMailProvider(environment);
  if (provider === "resend") {
    if (!settings.RESEND_API_KEY?.trim() || !settings.EMAIL_FROM?.trim()) return unavailableMailProvider(undefined, "resend");
    try { return createResendMailProvider(settings.RESEND_API_KEY.trim(), settings.EMAIL_FROM.trim()); }
    catch (error) { return unavailableMailProvider(error instanceof Error ? error.message : undefined); }
  }
  if (provider === "disabled" || provider === "none") return unavailableMailProvider("Email delivery is disabled. Set EMAIL_PROVIDER=resend, RESEND_API_KEY, and EMAIL_FROM to enable it.");
  return unavailableMailProvider("Email delivery is unavailable. EMAIL_PROVIDER must be resend or console.");
}

export function createResendMailProvider(apiKey: string, from: string, fetcher: typeof fetch = fetch): MailProvider {
  if (!apiKey.trim() || !from.trim() || /[\r\n]/.test(from)) throw new MailUnavailableError();
  const token = apiKey.trim(), sender = from.trim();
  return {
    kind: "delivery",
    stableAttemptKeys: true,
    async send(message, { signal } = {}) {
      let response: Response;
      try {
        response = await fetcher("https://api.resend.com/emails", {
          method: "POST",
          signal,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}) },
          body: JSON.stringify({ from: sender, to: [message.to], ...formattedEmail(message) }),
        });
      } catch {
        throw new MailDeliveryError("Email could not be delivered. Check the provider connection and retry.");
      }
      if (!response.ok) throw new MailDeliveryError(`Email could not be delivered (provider returned HTTP ${response.status}).`);
    },
  };
}
