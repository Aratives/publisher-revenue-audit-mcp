import test from "node:test";
import assert from "node:assert/strict";

import { parsePublicCliArgs, publicUsageText } from "./publicCli.js";

test("public CLI parses onboarding start and preserves opaque audit artifact id", () => {
  const command = parsePublicCliArgs([
    "onboarding",
    "start",
    "example.com",
    "--audit-artifact-id",
    "audit-1",
    "--idempotency-key",
    "request-1",
    "--json",
  ]);
  assert.equal(command.kind, "onboarding");
  if (command.kind !== "onboarding") return;
  assert.equal(command.operation, "start");
  assert.equal(command.domain, "example.com");
  assert.equal(command.input.auditArtifactId, "audit-1");
  assert.equal(command.options.idempotencyKey, "request-1");
  assert.equal(command.format, "json");
});

test("public CLI parses the journey goal and retag flags on onboarding start", () => {
  const command = parsePublicCliArgs([
    "onboarding",
    "start",
    "example.com",
    "--goal",
    "demand",
    "--retag",
    "after-approval",
  ]);
  assert.equal(command.kind, "onboarding");
  if (command.kind !== "onboarding") return;
  assert.equal(command.input.goal, "demand");
  assert.equal(command.input.retagTiming, "after_approval");
});

test("public CLI rejects --retag without the demand goal", () => {
  assert.throws(
    () => parsePublicCliArgs(["onboarding", "start", "example.com", "--retag", "now"]),
    /--retag requires --goal demand/,
  );
  assert.throws(
    () =>
      parsePublicCliArgs([
        "onboarding",
        "start",
        "example.com",
        "--goal",
        "adblock-recovery",
        "--retag",
        "now",
      ]),
    /--retag requires --goal demand/,
  );
});

test("public CLI maps submit-site and set-journey onboarding steps", () => {
  const submitSite = parsePublicCliArgs([
    "onboarding",
    "submit-site",
    "workspace-1",
    "--expected-version",
    "3",
  ]);
  assert.equal(submitSite.kind, "onboarding");
  if (submitSite.kind === "onboarding") {
    assert.equal(submitSite.action, "submit_site_for_approval");
    assert.equal(submitSite.input.expectedVersion, 3);
  }

  const setJourney = parsePublicCliArgs([
    "onboarding",
    "set-journey",
    "workspace-1",
    "--expected-version",
    "2",
    "--goal",
    "demand",
    "--retag",
    "now",
  ]);
  assert.equal(setJourney.kind, "onboarding");
  if (setJourney.kind === "onboarding") {
    assert.equal(setJourney.action, "set_journey");
    assert.equal(setJourney.input.goal, "demand");
    assert.equal(setJourney.input.retagTiming, "now");
  }
});

test("public CLI parses provider and mapping actions without exposing policy", () => {
  const provider = parsePublicCliArgs([
    "onboarding",
    "connect-provider",
    "workspace-1",
    "--provider",
    "gam",
  ]);
  assert.equal(provider.kind, "onboarding");
  if (provider.kind === "onboarding") {
    assert.equal(provider.action, "request_provider_connection");
    assert.equal(provider.input.provider, "gam");
  }

  const mapping = parsePublicCliArgs([
    "onboarding",
    "map-backup",
    "workspace-1",
    "--expected-version",
    "2",
    "--stable-placement-id",
    "placement-1",
    "--provider",
    "gam",
    "--provider-id",
    "unit-1",
  ]);
  assert.equal(mapping.kind, "onboarding");
  if (mapping.kind === "onboarding") {
    assert.equal(mapping.action, "map_placement_backup");
    assert.equal(mapping.input.expectedVersion, 2);
    assert.equal(mapping.input.stablePlacementId, "placement-1");
    assert.equal(mapping.input.providerId, "unit-1");
  }
});

test("public CLI requires optimistic concurrency inputs for mutating onboarding steps", () => {
  assert.throws(
    () => parsePublicCliArgs(["onboarding", "import-units", "workspace-1", "--provider", "gam"]),
    /requires --expected-version/,
  );
  assert.throws(
    () => parsePublicCliArgs(["onboarding", "submit", "workspace-1", "--expected-version", "2"]),
    /requires --revision-id/,
  );
  assert.throws(
    () => parsePublicCliArgs(["onboarding", "lock", "workspace-1", "--revision-id", "revision-1"]),
    /requires --expected-version/,
  );
  const verify = parsePublicCliArgs(["onboarding", "verify-installation", "workspace-1"]);
  assert.equal(verify.kind, "onboarding");
  if (verify.kind === "onboarding" && verify.operation === "action") {
    assert.equal(verify.action, "verify_installation");
  }
});

test("public CLI onboarding help exits through global help and documents recovery controls", () => {
  assert.deepEqual(parsePublicCliArgs(["onboarding", "preflight", "--help"]), { kind: "help" });
  assert.match(publicUsageText(), /\|rollback\|smoke/);
  assert.match(publicUsageText(), /SULVO_CONNECTOR_TOKEN/);
  assert.match(publicUsageText(), /--expected-version N/);
});

test("public CLI defaults to loopback login and accepts an explicit headless device fallback", () => {
  const login = parsePublicCliArgs([
    "onboarding",
    "login",
    "--auth-url",
    "https://connect.sulvo.test",
    "--credentials",
    "connector.json",
    "--json",
  ]);
  assert.equal(login.kind, "onboarding");
  if (login.kind === "onboarding") {
    assert.equal(login.operation, "login");
    assert.equal(login.authorizationServerUrl, "https://connect.sulvo.test");
    assert.equal(login.credentialPath, "connector.json");
    assert.equal(login.headless, false);
  }
  const headless = parsePublicCliArgs(["onboarding", "login", "--headless"]);
  assert.equal(headless.kind, "onboarding");
  if (headless.kind === "onboarding") assert.equal(headless.headless, true);
  assert.equal(parsePublicCliArgs(["onboarding", "logout"]).kind, "onboarding");
  assert.throws(() => parsePublicCliArgs(["onboarding", "login", "--token", "secret"]));
});

test("public CLI parses the boost command", () => {
  const bare = parsePublicCliArgs(["boost"]);
  assert.equal(bare.kind, "boost");
  const full = parsePublicCliArgs(["boost", "--cdn", "aws", "--dir", "./work"]);
  assert.equal(full.kind, "boost");
  if (full.kind === "boost") {
    assert.equal(full.cdn, "aws");
    assert.equal(full.dir, "./work");
  }
  const positional = parsePublicCliArgs(["boost", "fastly"]);
  if (positional.kind === "boost") assert.equal(positional.cdn, "fastly");
  const withReceiver = parsePublicCliArgs([
    "boost",
    "--cdn",
    "cloudflare",
    "--receiver",
    "0x1234567890abcdef1234567890ABCDEF12345678",
  ]);
  if (withReceiver.kind === "boost") {
    assert.equal(withReceiver.receiver, "0x1234567890abcdef1234567890ABCDEF12345678");
  }
  assert.throws(() => parsePublicCliArgs(["boost", "--receiver", "not-a-wallet"]), /--receiver must be/);
  assert.throws(() => parsePublicCliArgs(["boost", "--cdn", "vercel"]), /--cdn must be/);
  assert.throws(() => parsePublicCliArgs(["boost", "--nope"]), /Unknown boost argument/);
});
