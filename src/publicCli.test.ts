import test from "node:test";
import assert from "node:assert/strict";

import { formatBoostAdvancedSettingsNote, parsePublicCliArgs, publicUsageText, runPublicCli } from "./publicCli.js";
import { PACKAGE_VERSION } from "./version.js";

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
  // A real EIP-55 checksummed address; the old fixture was mixed-case with a checksum
  // that does not verify, which the CLI now rejects the same way the installers do.
  const CHECKSUMMED = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  const withReceiver = parsePublicCliArgs([
    "boost",
    "--cdn",
    "cloudflare",
    "--receiver",
    CHECKSUMMED,
  ]);
  if (withReceiver.kind === "boost") {
    assert.equal(withReceiver.receiver, CHECKSUMMED);
  }
  // All-lowercase carries no checksum to verify, so it stays acceptable.
  const lowercase = parsePublicCliArgs([
    "boost",
    "--receiver",
    "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed",
  ]);
  if (lowercase.kind === "boost") {
    assert.equal(lowercase.receiver, "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed");
  }
  assert.throws(() => parsePublicCliArgs(["boost", "--receiver", "not-a-wallet"]), /--receiver must be/);
  // A transposed character in a checksummed address must not reach the installer.
  assert.throws(
    () => parsePublicCliArgs(["boost", "--receiver", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAde"]),
    /EIP-55 checksum/,
  );
  assert.throws(
    () => parsePublicCliArgs(["boost", "--receiver", "0x0000000000000000000000000000000000000000"]),
    /zero address/,
  );
  assert.throws(() => parsePublicCliArgs(["boost", "--cdn", "vercel"]), /--cdn must be/);
  assert.throws(() => parsePublicCliArgs(["boost", "--nope"]), /Unknown boost argument/);
});

test("public CLI parses the Boost advanced settings flags", () => {
  const command = parsePublicCliArgs([
    "boost",
    "--cdn",
    "cloudflare",
    "--contribution",
    "paid-subscription",
    "--product-name",
    "The Daily",
    "--publisher-redirect-url",
    "https://example.com/subscribe",
  ]);
  assert.equal(command.kind, "boost");
  if (command.kind !== "boost") return;
  assert.deepEqual(command.advancedSettings, {
    contributionOption: "paid-subscription",
    productName: "The Daily",
    publisherRedirectUrl: "https://example.com/subscribe",
  });

  // Each setting stands alone; only paid-subscription drags a second flag in with it.
  const contributionOnly = parsePublicCliArgs(["boost", "--contribution", "email-capture"]);
  if (contributionOnly.kind === "boost") {
    assert.deepEqual(contributionOnly.advancedSettings, { contributionOption: "email-capture" });
  }
  const micropayment = parsePublicCliArgs(["boost", "--contribution", "MICROPAYMENT"]);
  if (micropayment.kind === "boost") {
    assert.deepEqual(micropayment.advancedSettings, { contributionOption: "micropayment" });
  }
  const productOnly = parsePublicCliArgs(["boost", "--product-name", "The Daily"]);
  if (productOnly.kind === "boost") {
    assert.deepEqual(productOnly.advancedSettings, { productName: "The Daily" });
  }
  // A redirect URL without paid-subscription is still a valid thing to store.
  const redirectOnly = parsePublicCliArgs(["boost", "--publisher-redirect-url", "http://example.com/join"]);
  if (redirectOnly.kind === "boost") {
    assert.deepEqual(redirectOnly.advancedSettings, { publisherRedirectUrl: "http://example.com/join" });
  }
  // Nothing passed means nothing to tell the publisher about afterwards.
  const bare = parsePublicCliArgs(["boost", "--cdn", "aws"]);
  if (bare.kind === "boost") assert.equal(bare.advancedSettings, undefined);
});

test("public CLI rejects bad Boost advanced settings values", () => {
  assert.throws(
    () => parsePublicCliArgs(["boost", "--contribution", "donation"]),
    /--contribution must be micropayment, paid-subscription, or email-capture/,
  );
  assert.throws(() => parsePublicCliArgs(["boost", "--contribution"]), /--contribution requires a value/);
  assert.throws(
    () => parsePublicCliArgs(["boost", "--publisher-redirect-url", "example.com/subscribe"]),
    /--publisher-redirect-url must be a full http:\/\/ or https:\/\/ URL/,
  );
  // A parseable URL on a scheme the mural cannot navigate to must not slip through.
  assert.throws(
    () => parsePublicCliArgs(["boost", "--publisher-redirect-url", "ftp://example.com/subscribe"]),
    /--publisher-redirect-url must be a full http:\/\/ or https:\/\/ URL/,
  );
  assert.throws(
    () => parsePublicCliArgs(["boost", "--product-name", "x".repeat(61)]),
    /--product-name must be at most 60 characters/,
  );
  const atLimit = parsePublicCliArgs(["boost", "--product-name", "x".repeat(60)]);
  if (atLimit.kind === "boost") assert.equal(atLimit.advancedSettings?.productName?.length, 60);
});

test("public CLI refuses paid-subscription without a publisher redirect URL", () => {
  // The whole reason the panel exists: with no redirect target the mural silently falls
  // through to the pay button, so this has to fail at parse time — before an install runs.
  assert.throws(
    () => parsePublicCliArgs(["boost", "--cdn", "cloudflare", "--contribution", "paid-subscription"]),
    /--contribution paid-subscription requires --publisher-redirect-url/,
  );
  assert.throws(
    () =>
      parsePublicCliArgs([
        "boost",
        "--contribution",
        "paid-subscription",
        "--product-name",
        "The Daily",
      ]),
    /publisherRedirectUrl/,
  );
});

test("Boost advanced settings note states plainly that nothing was applied", () => {
  const note = formatBoostAdvancedSettingsNote({
    contributionOption: "paid-subscription",
    productName: "The Daily",
    publisherRedirectUrl: "https://example.com/subscribe",
  });
  assert.match(note, /NOT applied by this command/);
  assert.match(note, /have NOT been stored/);
  // The publisher must be able to act on it without guessing where to go.
  assert.match(note, /Recover > Boost > choose the domain > Advanced settings/);
  for (const value of ["paid-subscription", "The Daily", "https://example.com/subscribe"]) {
    assert.ok(note.includes(value), `note must echo ${value}`);
  }
  // Only the settings the publisher actually passed are listed.
  const partial = formatBoostAdvancedSettingsNote({ contributionOption: "email-capture" });
  assert.ok(partial.includes("email-capture"));
  assert.ok(!partial.includes("Product name"));
  assert.ok(!partial.includes("Publisher redirect URL"));
});

test("public CLI treats a leading audit flag as an audit, and an unknown word as a command", () => {
  assert.throws(() => parsePublicCliArgs(["--json"]), /Missing publisher domain/);
  const flagged = parsePublicCliArgs(["--json", "example.com"]);
  assert.equal(flagged.kind, "audit");
  if (flagged.kind === "audit") assert.equal(flagged.format, "json");

  const domainFirst = parsePublicCliArgs(["example.com", "--markdown-and-json"]);
  assert.equal(domainFirst.kind, "audit");

  assert.throws(() => parsePublicCliArgs(["bogus-command", "example.com"]), /Unknown command: bogus-command/);
  assert.throws(() => parsePublicCliArgs(["example.com", "other.example"]), /Only one publisher domain is supported/);
});

test("public CLI parses --vertical on audit", () => {
  const command = parsePublicCliArgs(["audit", "example.com", "--vertical", "news", "--json"]);
  assert.equal(command.kind, "audit");
  if (command.kind === "audit") {
    assert.equal(command.input.vertical, "news");
  }
});

test("public CLI parses issues https and crawler commands", () => {
  const https = parsePublicCliArgs(["issues", "https", "example.com", "--csv"]);
  assert.equal(https.kind, "issues");
  if (https.kind === "issues") {
    assert.equal(https.check, "https");
    assert.equal(https.domain, "example.com");
    assert.equal(https.format, "csv");
  }

  const crawler = parsePublicCliArgs(["issues", "crawler", "example.com", "--json", "--out", "out.json"]);
  assert.equal(crawler.kind, "issues");
  if (crawler.kind === "issues") {
    assert.equal(crawler.check, "crawler");
    assert.equal(crawler.format, "json");
    assert.equal(crawler.outputPath, "out.json");
  }
});

test("public CLI help documents issues https and crawler", () => {
  const usage = publicUsageText();
  assert.match(usage, /issues https/);
  assert.match(usage, /issues crawler/);
  assert.match(usage, /issues agentic/);
  assert.match(usage, /publisher-revenue-audit agentic/);
  assert.match(usage, /publisher-revenue-audit --version/);
});

test("public CLI --version prints the package version", async () => {
  assert.deepEqual(parsePublicCliArgs(["--version"]), { kind: "version" });
  const chunks: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), cb?: (error?: Error | null) => void) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    const callback = typeof encoding === "function" ? encoding : cb;
    callback?.();
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await runPublicCli(["--version"]), 0);
    assert.equal(chunks.join(""), `${PACKAGE_VERSION}\n`);
  } finally {
    process.stdout.write = original;
  }
});

test("public CLI parses the agentic readiness command", () => {
  const viaIssues = parsePublicCliArgs(["issues", "agentic", "example.com", "--json"]);
  assert.equal(viaIssues.kind, "issues");
  if (viaIssues.kind === "issues") {
    assert.equal(viaIssues.check, "agentic");
    assert.equal(viaIssues.format, "json");
  }
  const topLevel = parsePublicCliArgs(["agentic", "example.com"]);
  assert.equal(topLevel.kind, "issues");
  if (topLevel.kind === "issues") assert.equal(topLevel.check, "agentic");
});

test("public CLI help documents the Boost advanced settings and their dashboard-only limit", () => {
  const usage = publicUsageText();
  assert.match(usage, /--contribution micropayment\|paid-subscription\|email-capture/);
  assert.match(usage, /--product-name NAME/);
  assert.match(usage, /--publisher-redirect-url URL/);
  assert.match(usage, /REQUIRED with --contribution paid-subscription/);
  assert.match(usage, /cannot and does not save them for you/);
});
