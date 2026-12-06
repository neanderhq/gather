# Managed email

Gather saves its email request in PostgreSQL in the same transaction as the invitation or password reset token. A notification saves its request after checking the recipient's access. Each job has a stable key and an immutable HTML and plain-text request. The request is encrypted with the app secret while Gather can submit it.

The web runtime uses the provisioned `NEANDER_EMAIL_API_URL` and the AWS default credential chain in `AWS_REGION`. It signs the request for `execute-api`. Invite and recovery actions can submit after their transaction commits. The existing scheduled review callback submits pending jobs and reads receipts. Neander handles downstream sending independently.

| State | Meaning |
| --- | --- |
| Pending submission | Gather saved the request and will attempt to hand it to Neander. |
| Queued | Neander saved the job and still has submission work pending. |
| Accepted | SES returned a provider message ID or sent confirmation. |
| Rejected | SES definitively rejected the initial submission. |
| Expired | The applicable send window closed before submission. |
| Uncertain | A request or provider submission may have succeeded without confirmation. |

Gather reads the same key after a missing POST response. If there is still no job and the request remains eligible, it submits the same saved bytes under that key. Once a receipt confirms Neander owns the job, Gather releases its local payload and reads only the receipt. Authorization, the recipient and the linked action are checked again before each attempted handoff. Already queued provider work cannot be withdrawn by this contract. SES acceptance establishes neither delivery to a mailbox nor single-copy delivery.

Previously completed notification sends remain completed. Previously attempted direct sends with no managed job retain their stored history and appear as uncertain where applicable. This app never creates a managed job for those older attempts. A previously unattempted notification remains eligible.

The managed worker may submit once more when the first submission remains unconfirmed after two minutes. Two accepted submissions can produce two copies. A hosted verification requires an authorized Gather staging project, a runtime role with POST and GET access to the managed endpoint, an active SES event path, test mailboxes and scheduler callback reachability. Local fixtures cover request persistence and receipt transitions. [Neander receipt contract](https://github.com/neanderhq/neander_backend/blob/c37559e2023ca9d21b6a980c1938340c137e9a77/docs/testing/project-aws-services.md#ses-send-receipts-and-incoming-mail)
