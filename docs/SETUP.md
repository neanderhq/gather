# Gather setup

Follow the current [README](../README.md) for locked install, local PostgreSQL,
generated credentials, migrations, fictional seeding and startup. The application
uses Node24.22.3/pnpm11.18.0; it is not a database-free frontend scaffold.

Use [development](development.md) for command/environment details and
[testing](testing.md) for disposable production-image verification. Published
instances use PostgreSQL and HTTPS. Production email uses the provisioned Neander
[managed email binding](MANAGED_EMAIL.md). Keep local data, secrets and console mail outside Git.
