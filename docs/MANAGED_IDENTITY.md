# Managed identity cutover

The Neander-issued Identity Platform tenant owns password verification and
credential changes in production. PostgreSQL owns wiki users, workspace roles,
invitation admission, one-time reset links and app sessions. The native UID is
the original wiki user ID. An email address alone never grants a workspace role.
The production runtime requires the assigned tenant and verifies native proofs
against it. Local development uses the existing local account implementation.

| Operation | Durable state and allowed transitions |
| --- | --- |
| Existing account | Reserve the original UID in the assigned tenant. Import the existing Better Auth scrypt credential and keep its normalization and salt encoding. After native UID and email are verified, link the credential and remove the local hash. Reconcile an interrupted import by the reserved UID. No production sign-in tests the old hash. |
| Registration | Reserve one enrollment for the exact registration or invitation and credential proof. Prepare the native UID without an enabled credential. Write the product user, workspace and membership in the existing transaction, then enable the assigned native credential. Release application sign-in after the exact native UID proves readiness. A retry with the same input resumes the same UID, role and workspace. A different request cannot adopt a pending enrollment. |
| Existing sessions | Import alone leaves the original application session and membership usable. A completed reset or changed native credential epoch invalidates older application sessions. Protected operations reject a session during a pending reset. Workspace deactivation keeps its current authorization and session semantics. |
| Recovery | Keep the 30-minute, one-use wiki reset link. Before changing a native password, commit a pending reset bound to the token and requested credential proof. On retry, prove that exact password at the native UID to reconcile an accepted mutation. Consume the reset token and delete old application sessions in a local transaction. A second successful consumption is invalid. After an interrupted link expires, signing in with the current native password can finish session revocation without repeating the password write. |
| Interrupted requests | Return a retryable error while a provider write or its local completion is unconfirmed. Resume through the same enrollment or reset intent. Reconcile an accepted native operation before repeating it. A completed enrollment requires sign-in with the native credential. Provider errors never trigger another production credential source. |

Pending enrollment and reset state stores a salted scrypt replay verifier using
the same parameters as the original app. It binds retries to the initial request
and is cleared on completion. Managed sign-in verifies the tenant credential.
No plaintext credential is stored in PostgreSQL.

Production activation also requires hosted proof of the native role, assigned
realm and currently deployed environment, with an orderly transition if a
previous revision can still accept credential writes. The local verification
uses tenant-specific protocol fixtures. The existing delivery path and
Neander's SES acknowledgement recovery are separate from this account
transition.
