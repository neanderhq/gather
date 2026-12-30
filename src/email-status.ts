export const managedEmailLabels = {
  pending: "Sending email",
  queued: "Sending email",
  accepted: "Email sent",
  rejected: "Email refused",
  expired: "Email not sent",
  uncertain: "Email not confirmed",
} as const;
export type ManagedEmailStatus = keyof typeof managedEmailLabels;
