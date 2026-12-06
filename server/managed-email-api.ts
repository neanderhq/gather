import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { Hash } from "@smithy/core/serde";
import { HttpRequest } from "@smithy/core/transport";
import { SignatureV4 } from "@smithy/signature-v4";

export type EmailReceipt =
  | { status: "queued" | "expired" }
  | { status: "accepted"; provider_message_id: string }
  | { status: "rejected"; error_code: string }
  | { status: "uncertain"; retry_at?: number };

export class EmailApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Managed email API returned HTTP ${status}.`);
    this.status = status;
  }
}

export function createManagedEmailApi(endpoint: string, region: string, fetcher = fetch) {
  const base = new URL(endpoint);
  if ((base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "host.docker.internal"].includes(base.hostname))) ||
      base.username || base.password || base.search || base.hash) throw new Error("Invalid managed email binding.");
  const signer = new SignatureV4({
    credentials: defaultProvider(), region, service: "execute-api", sha256: Hash.bind(null, "sha256"),
  });

  async function request(method: "GET" | "POST", key: string, body?: string, signal = AbortSignal.timeout(5_000)): Promise<EmailReceipt | null> {
    if (!/^[A-Za-z0-9._:~-]{1,128}$/.test(key)) throw new Error("Invalid managed email key.");
    const url = new URL(base);
    url.pathname = base.pathname.replace(/\/$/, "") + (method === "POST" ? "/v1/send" : "/v1/send/" + encodeURIComponent(key));
    const headers: Record<string, string> = { host: url.host };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] = key;
    }
    const signed = await signer.sign(new HttpRequest({
      method, protocol: url.protocol, hostname: url.hostname, port: url.port ? Number(url.port) : undefined,
      path: url.pathname, headers, body,
    }));
    const response = await fetcher(url, { method, headers: signed.headers, body, signal, redirect: "error" });
    if (method === "GET" && response.status === 404) return null;
    if (response.status !== 200 && !(method === "POST" && response.status === 202)) throw new EmailApiError(response.status);
    const receipt: Partial<{ status: string; provider_message_id: string; retry_at: number; error_code: string }> = await response.json();
    switch (receipt?.status) {
      case "queued": case "expired": return { status: receipt.status };
      case "accepted":
        if (typeof receipt.provider_message_id === "string" && receipt.provider_message_id) return { status: "accepted", provider_message_id: receipt.provider_message_id };
        break;
      case "rejected":
        if (typeof receipt.error_code === "string" && receipt.error_code) return { status: "rejected", error_code: receipt.error_code };
        break;
      case "uncertain":
        return { status: "uncertain", retry_at: Number.isFinite(receipt.retry_at) ? receipt.retry_at : undefined };
    }
    throw new Error("Invalid managed email receipt.");
  }

  return { request };
}
export type ManagedEmailApi = ReturnType<typeof createManagedEmailApi>;
