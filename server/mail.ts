import { renderGatherEmail } from "./mail-template.ts";
import type { ManagedEmailApi } from "./managed-email-api.ts";

export type Mail = {
  to: string;
  kind: "invitation" | "password-reset" | "mention" | "review-reminder";
  url: string;
  company?: string;
  pageTitle?: string;
  /** Who invites, and what the invited person may do on the page. */
  inviter?: string;
  pageRole?: "viewer" | "commenter" | "editor";
  /** Set when the person joins the workspace, too. */
  joins?: string;
  /** Public web address of the workspace's logo. */
  logo?: string;
  idempotencyKey?: string;
  legacyTextOnly?: boolean;
};
export interface MailProvider {
  kind: "console" | "delivery" | "test" | "unavailable";
  stableAttemptKeys?: boolean;
  managed?: { api: ManagedEmailApi; secret: string };
  send(message: Mail, options?: { signal?: AbortSignal }): Promise<void>;
}

export class MailDeliveryError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) { super(message); this.status = status; }
}

export class MailUnavailableError extends MailDeliveryError {
  constructor(message = "Email delivery is unavailable.") {
    super(message, 503);
  }
}

export function createMailProvider(environment: string, configured?: MailProvider): MailProvider {
  if (environment === "production") return configured?.kind === "delivery" || configured?.kind === "unavailable" ? configured : unavailableMailProvider(undefined, "unset");
  if (configured) return configured;
  return {
    kind: "console",
    async send(message) {
      console.info(`\n[Development email: ${message.kind}]\nTo: ${message.to}\n${message.company ? `Workspace: ${message.company}\n` : ""}${message.url}\n`);
    },
  };
}

function unavailableMailProvider(message?: string, warningMode?: string): MailProvider {
  return {
    kind: "unavailable",
    async send(mail) {
      if (warningMode) console.warn("Email delivery unavailable; no message was sent.", { provider: warningMode, kind: mail.kind });
      throw new MailUnavailableError(message);
    },
  };
}

function copyFor(message: Mail) {
  if (message.kind === "invitation" && message.pageTitle && message.inviter) {
    const may = message.pageRole === "editor" ? "edit" : message.pageRole === "commenter" ? "read and comment on" : "read";
    return {
      subject: `${message.inviter} shared “${message.pageTitle}” with you`,
      context: message.joins ? `${message.inviter} invites you to join ${message.company} as ${message.joins}, starting with the page “${message.pageTitle}”.`
        : `${message.inviter} invites you to ${may} the page “${message.pageTitle}” in ${message.company}.`,
      action: "Open the page",
      textAction: " Open it here",
    };
  }
  if (message.kind === "invitation") return {
    subject: `You’re invited to ${message.company ?? "Neander Team Wiki"}`,
    context: `You have been invited to ${message.company ?? "a Neander Team Wiki workspace"}.`,
    action: "Accept invitation",
    textAction: " Accept the invitation",
  };
  if (message.kind === "password-reset") return {
    subject: "Reset your Neander Team Wiki password",
    context: "Use this link to reset your password",
    action: "Reset password",
    textAction: "",
  };

  const workspace = message.company ? ` in ${message.company}` : "";
  if (message.kind === "mention") {
    const pageTitle = message.pageTitle ?? "a page";
    return {
      subject: `You were mentioned on ${pageTitle}`,
      context: `You were mentioned on “${pageTitle}”${workspace}.`,
      action: "View page",
      textAction: " View it here",
    };
  }

  const pageTitle = message.pageTitle ?? "Untitled";
  return {
    subject: `A page is due for review: ${pageTitle}`,
    context: `The page “${pageTitle}”${workspace} is due for review.`,
    action: "Open page for review",
    textAction: " Open it here",
  };
}

export function formattedEmail(message: Mail) {
  const copy = copyFor(message);
  return {
    subject: copy.subject,
    text: `${copy.context}${copy.textAction}: ${message.url}`,
    ...(message.legacyTextOnly ? {} : { html: renderGatherEmail(copy, message.url, message.logo && message.company ? { name: message.company, logo: message.logo } : undefined) }),
  };
}
