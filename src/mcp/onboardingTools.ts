import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  createActivationWorkspace,
  getActivationWorkspace,
  invokeActivationWorkspaceAction,
  type ActivationWorkspaceStatus,
  type CreateActivationWorkspaceInput,
  type OnboardingClientOptions,
} from "../client/onboardingClient.js";
import { READ_BOUNDED, WRITE_ADDITIVE, WRITE_DESTRUCTIVE } from "./toolAnnotations.js";

type ToolExtra = { authInfo?: AuthInfo };

export interface OnboardingToolDependencies {
  accessTokenForRequest?: (extra: ToolExtra) => string | Promise<string>;
  requestOptionsForRequest?: (extra: ToolExtra) => OnboardingClientOptions | Promise<OnboardingClientOptions>;
  apiUrl?: string;
  createWorkspace?: typeof createActivationWorkspace;
  getWorkspace?: typeof getActivationWorkspace;
  invokeAction?: typeof invokeActivationWorkspaceAction;
}

const outputFormat = z.enum(["markdown", "json"]).default("markdown").optional();
const workspaceId = z.string().min(1).max(128).describe("Activation workspace identifier returned by the start or status tool.");
const actionInput = z.record(z.string(), z.unknown()).default({}).optional().describe("Fields required by this journey action.");
const placementPlanInput = z.object({
  expectedVersion: z.number().int().positive(),
  payload: z.object({
    placements: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
    consentDeclaration: z.boolean().optional()
      .describe("Attest that consent requirements are accounted for. Preflight requires true."),
    runtimeDeclaration: z.boolean().optional()
      .describe("Attest that runtime placement behavior has been reviewed. Preflight requires true."),
  }).passthrough(),
}).passthrough().describe("A revision containing from 1 to 50 placements plus the consent/runtime attestations preflight requires.");
const idempotencyKey = z.string().min(1).max(128).optional().describe("Optional retry key. Reuse it when retrying the same mutation.");

const ACTION_TOOLS = [
  {
    name: "attach_sulvo_revenue_audit",
    action: "attach_audit",
    description: "Attach a current public revenue audit artifact. Input requires expectedVersion and auditArtifactId.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "connect_sulvo_backup_provider",
    action: "request_provider_connection",
    description: "Return the GAM or AdSense authorization URL. Input requires provider set to gam or adsense.",
    annotations: WRITE_ADDITIVE,
  },
  {
    name: "import_sulvo_backup_units",
    action: "import_provider_units",
    description: "Import connected provider units. Input requires provider and expectedVersion.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "review_sulvo_placement_recommendations",
    action: "review_recommendations",
    description: "Save accept, edit, or reject decisions. Input requires expectedVersion and decisions.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "save_sulvo_placement_plan",
    action: "save_placement_plan",
    description: "Save a placement revision. Input requires expectedVersion and payload.",
    annotations: WRITE_ADDITIVE,
  },
  {
    name: "map_sulvo_placement_backup",
    action: "map_placement_backup",
    description: "Map a display placement backup. Input requires expectedVersion, stablePlacementId, provider, and providerId.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "get_sulvo_installation_instructions",
    action: "get_installation",
    description: "Return installation values for the locked revision. Input is empty.",
    annotations: READ_BOUNDED,
  },
  {
    name: "verify_sulvo_placement_installation",
    action: "verify_installation",
    description: "Verify every stable placement container and the inert loader for the locked revision.",
    annotations: WRITE_ADDITIVE,
  },
  {
    name: "lock_sulvo_placement_revision",
    action: "lock_revision",
    description: "Lock the exact mapped revision. Input requires expectedVersion and revisionId.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "run_sulvo_activation_preflight",
    action: "run_preflight",
    description: "Run the complete bounded activation preflight for the locked workspace revision.",
    annotations: WRITE_ADDITIVE,
  },
  {
    name: "verify_sulvo_site_ownership",
    action: "verify_ownership",
    description: "Verify the required ads.txt and inert Sulvo head-tag ownership evidence.",
    annotations: WRITE_ADDITIVE,
  },
  {
    name: "submit_sulvo_activation_workspace",
    action: "submit_for_approval",
    description: "Submit the proven revision. Input requires expectedVersion and revisionId.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "submit_sulvo_site_for_approval",
    action: "submit_site_for_approval",
    description: "Retag-after-approval journeys: submit the bare site for Google approval (ads.txt ownership only, no tags). Input requires expectedVersion.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "set_sulvo_onboarding_journey",
    action: "set_journey",
    description: "Set or change the journey intake answers on the workspace. Input requires expectedVersion plus at least one of mode, goal, retagTiming.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "rollback_sulvo_activation",
    action: "rollback",
    description: "Return the workspace domain to publisher-owned backup-only serving.",
    annotations: WRITE_DESTRUCTIVE,
  },
  {
    name: "get_sulvo_activation_smoke_status",
    action: "get_smoke_status",
    description: "Return active-probe, real-page, and remediation status for the latest activation attempt.",
    annotations: READ_BOUNDED,
  },
] as const;

export function registerOnboardingTools(server: McpServer, dependencies: OnboardingToolDependencies): void {
  const createWorkspace = dependencies.createWorkspace ?? createActivationWorkspace;
  const getWorkspace = dependencies.getWorkspace ?? getActivationWorkspace;
  const invokeAction = dependencies.invokeAction ?? invokeActivationWorkspaceAction;

  server.tool(
    "start_sulvo_revenue_onboarding",
    "Create or resume a verified-account activation workspace after the public audit and signup steps.",
    {
      domain: z.string().min(1).max(253),
      auditArtifactId: z.string().min(1).max(8192).optional(),
      goal: z.enum(["demand", "adblock_recovery"]).optional()
        .describe("The publisher's #1 goal: increase demand and CPMs, or recover ad-blocked impressions (Boost)."),
      retagTiming: z.enum(["now", "after_approval"]).optional()
        .describe("Demand goal only: retag now (requires passback/backup mapping) or after site approval (no passback)."),
      idempotencyKey,
      outputFormat,
    },
    WRITE_ADDITIVE,
    async (input, extra) => {
      if (input.retagTiming && input.goal !== "demand") {
        throw new Error("retagTiming requires goal \"demand\".");
      }
      const createInput: CreateActivationWorkspaceInput = { domain: input.domain };
      if (input.auditArtifactId) createInput.auditArtifactId = input.auditArtifactId;
      createInput.journey = {
        mode: "agent",
        ...(input.goal ? { goal: input.goal } : {}),
        ...(input.retagTiming ? { retagTiming: input.retagTiming } : {}),
      };
      const result = await createWorkspace(createInput, await requestOptions(dependencies, extra, input.idempotencyKey));
      return toolResult(result, input.outputFormat);
    },
  );

  server.tool(
    "get_sulvo_revenue_onboarding_status",
    "Return the backend-owned journey stage, readiness dimensions, and one next best action.",
    { workspaceId, outputFormat },
    READ_BOUNDED,
    async (input, extra) => {
      const result = await getWorkspace(input.workspaceId, await requestOptions(dependencies, extra));
      return toolResult(result, input.outputFormat);
    },
  );

  for (const tool of ACTION_TOOLS) {
    const toolInput = tool.action === "save_placement_plan" ? placementPlanInput : actionInput;
    server.tool(
      tool.name,
      tool.description,
      { workspaceId, input: toolInput, idempotencyKey, outputFormat },
      tool.annotations,
      async (input, extra) => {
        const result = await invokeAction(
          input.workspaceId,
          tool.action,
          input.input ?? {},
          await requestOptions(dependencies, extra, input.idempotencyKey),
        );
        return toolResult(result, input.outputFormat);
      },
    );
  }
}

async function requestOptions(
  dependencies: OnboardingToolDependencies,
  extra: ToolExtra,
  requestId?: string,
): Promise<OnboardingClientOptions> {
  if (dependencies.requestOptionsForRequest) {
    return { ...(await dependencies.requestOptionsForRequest(extra)), apiUrl: dependencies.apiUrl, idempotencyKey: requestId };
  }
  if (!dependencies.accessTokenForRequest) throw new Error("Onboarding access token resolver is required.");
  return {
    accessToken: await dependencies.accessTokenForRequest(extra),
    apiUrl: dependencies.apiUrl,
    idempotencyKey: requestId,
  };
}

function toolResult(workspace: ActivationWorkspaceStatus, format: "markdown" | "json" = "markdown") {
  return {
    content: [
      {
        type: "text" as const,
        text: format === "json" ? JSON.stringify(workspace, null, 2) : formatWorkspace(workspace),
      },
    ],
  };
}

export function formatWorkspace(workspace: ActivationWorkspaceStatus): string {
  const lines = [
    "# Sulvo Revenue Setup",
    "",
    `- Domain: ${workspace.domain}`,
    `- Workspace: ${workspace.workspaceId}`,
    `- Stage: ${workspace.stage}`,
    ...(workspace.journey && typeof workspace.journey === "object"
      ? [`- Journey: ${Object.entries(workspace.journey as Record<string, unknown>).map(([key, value]) => `${key}=${value}`).join(", ")}`]
      : []),
    `- Progress: ${workspace.progress.completed}/${workspace.progress.total}`,
  ];
  const direction = directionFor(workspace.nextAction.code, workspace);
  lines.push("", "## Next Action", direction.title);
  if (workspace.nextAction.blockingReasonCodes.length) {
    lines.push("", `Blocked by: ${workspace.nextAction.blockingReasonCodes.join(", ")}`);
  }
  if (Array.isArray(workspace.setupChecklist) && workspace.setupChecklist.length) {
    lines.push("", "## Audit Setup Checklist");
    for (const item of workspace.setupChecklist) {
      if (typeof item !== "object" || item === null) continue;
      const checklistItem = item as Record<string, unknown>;
      lines.push(
        `- [${checklistItem.state === "completed" ? "x" : " "}] ${String(checklistItem.priority ?? "P2")}: ${String(checklistItem.label ?? checklistItem.code ?? "Audit follow-up")}`,
      );
    }
  }
  if (direction.command) lines.push("", `Run: \`${direction.command.replace("<workspace-id>", workspace.workspaceId)}\``);
  if (direction.tool) lines.push("", `MCP tool: \`${direction.tool}\``);
  if (workspace.idempotencyKey) lines.push("", `Retry key: \`${workspace.idempotencyKey}\``);
  appendActionResult(lines, workspace.actionResult);
  return lines.join("\n");
}

/**
 * The backend actionResult is untrusted: a spoofed or compromised response could carry an
 * `authorizationUrl` pointing at an arbitrary (or non-http) target that we then render as an
 * actionable `Open: <url>` link. Only surface it as actionable when it is a plain https URL with no
 * embedded credentials (which would let `https://accounts.google.com@evil.example/` masquerade as a
 * trusted host); anything else is withheld rather than rendered clickable.
 */
function safeAuthorizationUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password) return undefined;
  return url.href;
}

function appendActionResult(lines: string[], value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  const result = value as Record<string, unknown>;
  if (typeof result.authorizationUrl === "string") {
    const safeUrl = safeAuthorizationUrl(result.authorizationUrl);
    if (safeUrl) {
      lines.push("", "## Authorization", `Open: ${safeUrl}`);
    } else {
      lines.push(
        "",
        "## Authorization",
        "The backend returned an authorization link that is not a valid https URL, so it has been withheld. Retry, or contact Sulvo support if this persists.",
      );
    }
  }
  const headTag = result.headTag;
  const adsTxt = result.adsTxt;
  if (typeof headTag === "object" && headTag !== null && typeof (headTag as Record<string, unknown>).html === "string") {
    lines.push("", "## Head Tag", "```html", String((headTag as Record<string, unknown>).html), "```");
    if (typeof (headTag as Record<string, unknown>).loaderHtml === "string") {
      lines.push("", "## Inert Loader", "```html", String((headTag as Record<string, unknown>).loaderHtml), "```");
    }
  }
  if (typeof adsTxt === "object" && adsTxt !== null) {
    const requiredLines = (adsTxt as Record<string, unknown>).requiredLines;
    if (Array.isArray(requiredLines) && requiredLines.length) {
      lines.push("", "## ads.txt (required lines)", "```text", ...requiredLines.map(String), "```");
    } else if (typeof (adsTxt as Record<string, unknown>).line === "string") {
      lines.push("", "## ads.txt", "```text", String((adsTxt as Record<string, unknown>).line), "```");
    }
  }
  if (Array.isArray(result.containers)) {
    lines.push("", "## Placement Containers");
    for (const container of result.containers) {
      if (typeof container === "object" && container !== null && typeof (container as Record<string, unknown>).html === "string") {
        lines.push("", "```html", String((container as Record<string, unknown>).html), "```");
      }
    }
  }
}

function directionFor(code: string, workspace: ActivationWorkspaceStatus): { title: string; command?: string; tool?: string } {
  const expectedVersion = workspace.version;
  const draftRevisionId = typeof workspace.currentDraftRevisionId === "string" ? workspace.currentDraftRevisionId : "<revision-id>";
  const lockedRevisionId = typeof workspace.lockedRevisionId === "string" ? workspace.lockedRevisionId : draftRevisionId;
  const directions: Record<string, { title: string; command?: string; tool?: string }> = {
    connect_provider: { title: "Connect GAM or AdSense.", command: "publisher-revenue-audit onboarding connect-provider <workspace-id> --provider gam", tool: "connect_sulvo_backup_provider" },
    import_inventory: { title: "Import eligible backup units.", command: `publisher-revenue-audit onboarding import-units <workspace-id> --provider gam --expected-version ${expectedVersion}`, tool: "import_sulvo_backup_units" },
    save_placement_plan: {
      title: "Save the placement plan as a draft revision (required before backup mapping).",
      command: `publisher-revenue-audit onboarding save-plan <workspace-id> --expected-version ${expectedVersion} --data-json '{"payload":{"placements":[...],"consentDeclaration":true,"runtimeDeclaration":true}}'`,
      tool: "save_sulvo_placement_plan",
    },
    review_recommendations: { title: "Review the imported placement recommendations, then submit accept/edit/reject decisions.", command: `publisher-revenue-audit onboarding review-recommendations <workspace-id> --expected-version ${expectedVersion} --data-json '{"decisions":[{"provider":"gam","providerId":"<provider-unit-id>","decision":"accept"}]}'`, tool: "review_sulvo_placement_recommendations" },
    map_backups: { title: "Map every placement to a compatible GAM or AdSense backup unit.", command: `publisher-revenue-audit onboarding map-backup <workspace-id> --expected-version ${expectedVersion} --stable-placement-id <placement-id> --provider gam --provider-id <provider-unit-id>`, tool: "map_sulvo_placement_backup" },
    verify_installation: { title: "Verify the stable placement containers.", command: "publisher-revenue-audit onboarding verify-installation <workspace-id>", tool: "verify_sulvo_placement_installation" },
    verify_ownership: { title: "Verify ads.txt and the inert head tag.", command: "publisher-revenue-audit onboarding verify-ownership <workspace-id>", tool: "verify_sulvo_site_ownership" },
    lock_revision: { title: "Lock the mapped placement revision.", command: `publisher-revenue-audit onboarding lock <workspace-id> --expected-version ${expectedVersion} --revision-id ${draftRevisionId}`, tool: "lock_sulvo_placement_revision" },
    run_preflight: { title: "Run the complete activation preflight.", command: "publisher-revenue-audit onboarding preflight <workspace-id>", tool: "run_sulvo_activation_preflight" },
    submit_for_approval: { title: "Submit the proven setup for Google approval tracking.", command: `publisher-revenue-audit onboarding submit <workspace-id> --expected-version ${expectedVersion} --revision-id ${lockedRevisionId}`, tool: "submit_sulvo_activation_workspace" },
    submit_site_for_approval: {
      title: "Submit the bare site for Google approval (retag-after-approval journey; no tags needed yet).",
      command: `publisher-revenue-audit onboarding submit-site <workspace-id> --expected-version ${expectedVersion}`,
      tool: "submit_sulvo_site_for_approval",
    },
    await_google_approval: {
      title:
        "While Google approval is pending, activate your demand: connect the Relabe special connectors and Amazon in the Sulvo dashboard (Revenue Setup, 'Activate demand' step — dashboard-only). Approval lands on its own and serving switches on automatically.",
    },
    activation_ready: { title: "All approval gates are clear; activation is being evaluated." },
    // Google is done but the promotion predicate still refuses — the blocking reason
    // codes travel with the action, so the agent can name the actual blocker.
    activation_blocked: {
      title:
        "Approvals are through, but an activation check still blocks serving — resolve the blocking reason codes, then re-run status.",
    },
  };
  const direction = directions[code];
  // A site an operator or a failed smoke check took OFF Sulvo serving keeps stage
  // "activated" and its verified_live smoke — only servingMode moves to backup_only. Gating
  // on stage therefore told an agent "serving is live" about a site that is not serving,
  // including in the reply to its own rollback command. Actual serving is servingMode alone,
  // which is what the dashboard's completion predicate uses.
  if (workspace.servingMode === "sulvo_live") {
    const smoke = workspace.smoke;
    const smokeVerified =
      typeof smoke === "object" && smoke !== null &&
      (smoke as Record<string, unknown>).state === "verified_live";
    // Post-live placement edits still produce real work (e.g. map_backups) — never
    // suppress an actionable direction just because serving is live.
    if (direction && code !== "activation_ready" && code !== "await_google_approval" && code !== "activation_blocked") {
      return direction;
    }
    if (!smokeVerified) {
      return {
        title:
          "Serving is live — automatic verification is in progress; nothing to do right now.",
      };
    }
    // Matches the dashboard's completion predicate (sulvo_live + verified smoke).
    return {
      title:
        "Setup complete — serving is live with upgraded demand. If the special demand connectors (Relabe/Amazon) were not activated during setup, connect them in the Sulvo dashboard (Revenue Setup, 'Activate demand' step).",
    };
  }
  // Not serving, but previously activated: the site was rolled back and deliberately will
  // NOT auto-promote again. Say that instead of reporting the pre-rollback next action, which
  // reads as though nothing happened.
  if (workspace.stage === "activated") {
    return {
      title:
        "Sulvo serving is PAUSED for this site (rolled back to the publisher's existing setup) and will not resume on its own. Re-enable it from the Sulvo dashboard: Revenue Setup -> Approval -> Evaluate activation.",
    };
  }
  return direction ?? { title: `Continue with backend action: ${code}.` };
}
