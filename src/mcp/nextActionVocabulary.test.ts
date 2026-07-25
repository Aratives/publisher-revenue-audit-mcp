import assert from "node:assert/strict";
import test from "node:test";

import { formatWorkspace } from "./onboardingTools.js";
import type { ActivationWorkspaceStatus } from "../client/onboardingClient.js";

/**
 * Third surface of the nextAction contract.
 *
 * surge-back emits the codes, surge-front renders them as copy, and this server renders
 * them as agent directions. All three keep independent copies of the vocabulary, so a new
 * backend code can ship here with no direction and an agent is told nothing about what to
 * do next. Mirrors surge-back/specs/services/activation-workspaces/next-action-vocabulary
 * .spec.js and surge-front/tests/unit/views/onboarding/action-copy-coverage.spec.js — when
 * one fails after a code change, these are the other two to update.
 */
const BACKEND_NEXT_ACTION_CODES = [
  "activation_blocked",
  "activation_ready",
  "await_google_approval",
  "connect_provider",
  "import_inventory",
  "lock_revision",
  "map_backups",
  "review_recommendations",
  "run_preflight",
  "save_placement_plan",
  "submit_for_approval",
  "submit_site_for_approval",
  "verify_installation",
  "verify_ownership",
];

const workspaceWith = (code: string): ActivationWorkspaceStatus =>
  ({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "draft",
    readiness: {},
    reasonCodes: [],
    progress: { completed: 1, total: 8 },
    nextAction: { code, href: null, blockingReasonCodes: [] },
    version: 2,
  }) as unknown as ActivationWorkspaceStatus;

test("every backend nextAction code has an agent direction", () => {
  const missing: string[] = [];
  for (const code of BACKEND_NEXT_ACTION_CODES) {
    const rendered = formatWorkspace(workspaceWith(code));
    const section = rendered.split("## Next Action")[1] ?? "";
    // With no direction the title renders empty, leaving the heading bare.
    if (section.trim().split("\n")[0].trim().length === 0) missing.push(code);
  }
  assert.deepEqual(missing, [], `nextAction codes with no direction: ${missing.join(", ")}`);
});

test("directions do not silently echo the raw code back to the agent", () => {
  for (const code of BACKEND_NEXT_ACTION_CODES) {
    const rendered = formatWorkspace(workspaceWith(code));
    const section = (rendered.split("## Next Action")[1] ?? "").trim().split("\n")[0].trim();
    assert.notEqual(section, code, `direction for ${code} is just the code`);
    assert.ok(section.length > 10, `direction for ${code} is too short to be guidance: "${section}"`);
  }
});

test("an unknown future code still renders without throwing", () => {
  const rendered = formatWorkspace(workspaceWith("some_future_code"));
  assert.ok(rendered.includes("## Next Action"));
});
