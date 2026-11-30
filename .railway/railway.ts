import { defineRailway, preserve, project, service } from "railway/iac";

// This repository manages only the hosted MCP service. Redis and its volume stay outside this partial.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "publisher-revenue-mcp";

export default defineRailway(() => {
  const mcp = service("publisher-revenue-mcp", {
    build: { builder: "NIXPACKS", buildCommand: "npm run build" },
    // Restart policy is left at Railway's default: restart on failure, up to 10 times.
    deploy: {
      startCommand: "node dist/launch.js",
      healthcheckPath: "/healthz",
      healthcheckTimeout: 300,
    },
    domains: ["publisher-revenue-audit.sulvo.com"],
    // This partial owns the service's variables, so every one must be listed or apply deletes it.
    // preserve() keeps the value set in Railway without writing it here.
    env: {
      MCP_PUBLIC_URL: preserve(),
      MCP_REGISTRY_DOMAIN_PROOF: preserve(),
      MCP_SERVER: preserve(),
      OPENAI_APPS_CHALLENGE: preserve(),
      REDIS_URL: preserve(),
      SULVO_API_URL: preserve(),
      SULVO_CONNECTOR_AUTH_URL: preserve(),
      SULVO_INTERNAL_API_KEY: preserve(),
      SULVO_OAUTH_ENC_KEY: preserve(),
      SULVO_REPORT_SENDGRID_KEY: preserve(),
      SULVO_REPORT_FROM_EMAIL: preserve(),
      SULVO_REPORT_HMAC_KEY: preserve(),
    },
  });
  return project("publisher-revenue-audit", {
    resources: [mcp],
  });
});
