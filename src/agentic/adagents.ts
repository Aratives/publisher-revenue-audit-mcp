export interface AdAgentsValidation {
  present: boolean;
  url: string;
  validJson: boolean;
  hasAuthorizedAgents: boolean;
  hasProperties: boolean;
  issues: string[];
}

/**
 * Loosely validate an adagents.json response (the AdCP "ads.txt for agents"
 * file). Presence requires a 2xx response with a non-empty body; structure is
 * checked leniently for the expected `authorized_agents` and `properties`
 * fields without enforcing the full schema.
 */
export function validateAdAgentsJson(status: number, body: string, url: string): AdAgentsValidation {
  const base: AdAgentsValidation = {
    present: false,
    url,
    validJson: false,
    hasAuthorizedAgents: false,
    hasProperties: false,
    issues: [],
  };
  if (status < 200 || status >= 300 || !body.trim()) {
    base.issues.push(`adagents.json returned HTTP ${status}.`);
    return base;
  }

  base.present = true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
    base.validJson = true;
  } catch {
    base.issues.push("adagents.json is not valid JSON.");
    return base;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    base.issues.push("adagents.json root is not a JSON object.");
    return base;
  }

  const record = parsed as Record<string, unknown>;
  base.hasAuthorizedAgents = Array.isArray(record.authorized_agents) && record.authorized_agents.length > 0;
  base.hasProperties = Array.isArray(record.properties) && record.properties.length > 0;
  if ("authorized_agents" in record && !Array.isArray(record.authorized_agents)) {
    base.issues.push("authorized_agents is present but is not an array.");
  }
  if ("properties" in record && !Array.isArray(record.properties)) {
    base.issues.push("properties is present but is not an array.");
  }
  if (!base.hasAuthorizedAgents && !base.hasProperties) {
    base.issues.push("Neither authorized_agents nor properties entries were found.");
  }
  return base;
}

/**
 * Build a best-effort adagents.json starting artifact for a domain. The
 * authorized_agents entry is an explicit placeholder the publisher must
 * replace; it is not a real authorization.
 */
export function buildAdAgentsDraft(
  domain: string,
  adsTxtDetected: boolean | undefined,
): { draft: Record<string, unknown>; notes: string[] } {
  const draft = {
    $schema: "https://adcontextprotocol.org/schemas/v1/adagents.json",
    properties: [
      {
        property_type: "website",
        name: domain,
        identifiers: [{ type: "domain", value: domain }],
      },
    ],
    authorized_agents: [
      {
        url: "https://buyer-agent.example.com",
        authorized_for:
          "TODO: replace with each buyer agent you authorize and describe the scope (for example: direct media buying on your behalf).",
      },
    ],
  };

  const notes = [
    "This draft is a starting artifact only. Replace the placeholder authorized_agents entry before publishing; publishing the placeholder does not authorize any agent.",
    "Publish the final file at /.well-known/adagents.json (or /adagents.json) over HTTPS and keep it aligned with your actual agent relationships.",
  ];
  if (adsTxtDetected === true) {
    notes.push("ads.txt was detected on this domain; keep adagents.json consistent with the supply-chain authorization already declared there.");
  } else if (adsTxtDetected === false) {
    notes.push("ads.txt was not detected on this domain; buyer agents may look for both ads.txt and adagents.json when evaluating a publisher.");
  } else {
    notes.push("ads.txt presence could not be determined during this run.");
  }
  return { draft, notes };
}
