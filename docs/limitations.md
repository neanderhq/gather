# Scope and limits

Gather implements a team wiki, not the full Notion product. It includes rich
pages and tables, a page tree, team spaces, role/grant-based access, discussions
and mentions, private attachments, revision history, review reminders, search,
Markdown exchange, archive/restore and explicit public snapshots.

## Delivery and operations

The template requires Neander’s managed email endpoint for production invitations and password reset. It contains fictional data only. See [managed email](MANAGED_EMAIL.md) for the status and recovery limits.

Published deployments use Neander-managed EventBridge Scheduler and a declared
Lambda. It calls the app over its provisioned HTTPS origin once per minute.
The app stores discovery progress and pending reminders in PostgreSQL so work
can continue on the next run. Review reminder email uses the same managed job and receipt flow. Local development uses the process worker. Rate limiting is per-process
and keyed from the socket; arbitrary forwarded headers are not trusted.

Production requires PostgreSQL, HTTPS and a strong generated auth secret. Run
migrations before startup. Private attachment bytes are stored in PostgreSQL in
production so instance replacement does not discard them. Establish and test
your own consistent backup/restore process; see [the guide](BACKUP_RESTORE.md).

Public snapshots intentionally expose the captured page content by bearer URL
until revoked. They are separate from a deployment of the whole app. Browser
Save as PDF uses the browser's print facility, not a server PDF generation service.
Realtime multiplayer editing, domain verification and MFA are outside this scope.

## Mention input verification

Source intake recorded a discard confirmation when tapping a mention recipient
in a native inline reply. The template fixes that interaction through the
native comment controllers and keeps suggestions inside a resized viewport.
Browser regressions exercise keyboard, mouse and touch selection, saved tokens,
resolved recipients and notifications, plus the normal outside-click draft warning.
Generic touch and Android mobile emulation pass. These are emulated checks,
not physical-phone tests or a fresh comparison with Notion.

No package/image scanner can prove the absence of vulnerabilities. Keep source
checks, image scans, application permission tests and actual browser evidence
distinct from a claim of general production readiness.
