import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { READ_BOUNDED } from "./toolAnnotations.js";

const BOOST_REQUIREMENTS: Record<string, string> = {
  cloudflare: "Node 18+, the site proxied through Cloudflare (orange cloud), and a Wrangler login or API token.",
  aws: "Node 18+ and AWS credentials able to deploy the provided CloudFormation template.",
  fastly: "Node 18+ and a Fastly API token for the service fronting the site.",
};

export function registerBoostTools(server: McpServer): void {
  server.tool(
    "get_sulvo_boost_setup",
    "Instructions for setting up Sulvo Boost: first-party serving from the publisher's own CDN that recovers ad-blocked impressions. Covers Cloudflare, AWS and Fastly, plus the WordPress plugin for publishers who would rather not use a terminal.",
    {
      cdn: z.enum(["cloudflare", "aws", "fastly"]).optional()
        .describe("The CDN fronting the site; omit to get all three options."),
    },
    READ_BOUNDED,
    async (input) => ({
      content: [{ type: "text", text: formatBoostSetup(input.cdn) }],
    }),
  );
}

export function formatBoostSetup(cdn?: "cloudflare" | "aws" | "fastly"): string {
  const cdns = cdn ? [cdn] : (Object.keys(BOOST_REQUIREMENTS) as Array<keyof typeof BOOST_REQUIREMENTS>);
  const lines = [
    "# Sulvo Boost setup",
    "",
    "Boost deploys a small worker into the publisher's OWN CDN account so Sulvo serves first-party — recovering impressions lost to ad blockers and speeding up ad delivery. Everything runs in the publisher's account; they control it and can remove it any time.",
    "",
    "Run the guided installer (downloads itself, then asks for zone, host, and the Sulvo account id `ai` — shown in the Surge dashboard under Recover > Boost):",
    "",
  ];
  for (const key of cdns) {
    lines.push(`## ${key}`, "", "```bash", `npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit boost --cdn ${key}`, "```", "", `Needs: ${BOOST_REQUIREMENTS[key]}`, "");
  }
  lines.push(
    "The installer is interactive, and its prompts can ask for CDN credentials such as API tokens. The publisher should run the command in their own terminal and answer the prompts there. An assistant should not collect or relay those credentials.",
  );
  lines.push("");
  lines.push(
    "x402 agent payments are on by default: AI agents and scrapers pay a per-page USDC micropayment on Base instead of reading gated pages free, and human wallet/QR contributions work the same way. Everything settles to the Treasury and is automatically paid out to the publisher with their earnings, with no fee — no wallet setup. Works on all three CDN bundles (the HTML agent gate applies on Cloudflare and Fastly; AWS covers discovery + the paid content API).",
  );
  lines.push("");
  lines.push(
    "## Advanced Boost settings (dashboard-only)",
    "",
    "What the unblock mural asks a reader for is a per-domain setting on the publisher's Sulvo account: the contribution option (`micropayment`, `paid-subscription`, or `email-capture`), the product name shown in the sign-in prompt, and the redirect URL a paid-subscription mural sends readers to.",
    "",
    "The CLI accepts them as flags and validates them:",
    "",
    "```bash",
    `npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit boost --cdn ${cdns[0]} \\`,
    "  --contribution paid-subscription \\",
    "  --product-name \"The Daily\" \\",
    "  --publisher-redirect-url https://example.com/subscribe",
    "```",
    "",
    "IMPORTANT: the CLI does NOT apply them. There is no public API for these settings — saving them requires a signed-in Sulvo dashboard session, which neither the CLI nor this MCP server holds. The command checks the values (and refuses `paid-subscription` without a redirect URL, because that combination makes the mural fall through to the pay button) and then prints where to enter them. Tell the publisher to set them in the Sulvo dashboard: Recover > Boost > choose the domain > Advanced settings. Never report them as configured from a CLI run.",
  );
  lines.push("");
  lines.push(
    "## WordPress (no terminal)",
    "",
    "A publisher on WordPress who does not want to use a terminal can install the Unblocker Boost plugin (https://publisher-revenue-audit.sulvo.com/boost/installers/wordpress.zip) and deploy the worker to Cloudflare from one form in WP Admin. It still needs the site to be on Cloudflare — a plugin alone cannot serve first-party, because WordPress sits at the origin behind the CDN.",
    "",
    "IMPORTANT when recommending it: the plugin routes the worker to the script path only. That recovers ad-blocked impressions in full, but it does NOT enable x402 agent payments — charging agents needs the worker in front of the pages themselves, which only the CLI command above sets up. Recommend the plugin for impression recovery without a terminal; recommend the CLI when the publisher wants agents to pay.",
  );
  return lines.join("\n");
}
