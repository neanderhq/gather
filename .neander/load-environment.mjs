import { readFileSync } from "node:fs";

const required = ["DATABASE_URL", "APP_URL", "BETTER_AUTH_SECRET"];
const allowed = new Set([
  ...required, "DEMO_PASSWORD", "NEANDER_EMAIL_API_URL", "NEANDER_EMAIL_FROM", "AWS_SES_CONFIGURATION_SET",
  "AWS_REGION", "AWS_SCHEDULER_GROUP", "AWS_SCHEDULER_EXECUTION_ROLE_ARN",
  "AWS_LAMBDA_EXECUTION_ROLE_ARN", "AWS_LAMBDA_FUNCTION_PREFIX", "WIKI_REVIEW_FUNCTION_ARN",
  "NEANDER_AUTH_PROJECT_ID", "NEANDER_AUTH_TENANT_ID", "NEANDER_AUTH_API_KEY", "NEANDER_AUTH_DOMAIN", "NEANDER_AUTH_PROVIDERS",
]);
const seen = new Set();
for (const line of readFileSync("/run/secrets/neander_environment", "utf8").split("\n")) {
  if (!line) continue;
  const separator = line.indexOf("=");
  const name = line.slice(0, separator), value = line.slice(separator + 1);
  if (separator < 1 || !allowed.has(name) || seen.has(name) || /[\r\x00]/.test(value)) {
    throw new Error("Invalid managed environment bundle.");
  }
  seen.add(name);
  process.env[name] = value;
}
if (required.some(name => !seen.has(name) || !process.env[name])) throw new Error("Missing managed environment input.");
