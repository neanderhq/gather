export const managedEmailLabels = {
  pending: "Email pending submission",
  queued: "Email queued by Neander",
  accepted: "Email accepted by the provider",
  rejected: "Email rejected by the provider",
  expired: "Email request expired",
  uncertain: "Email acceptance unconfirmed",
} as const;
export type ManagedEmailStatus = keyof typeof managedEmailLabels;
