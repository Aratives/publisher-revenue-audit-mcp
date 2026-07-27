import test from "node:test";
import assert from "node:assert/strict";

import {
  OnboardingRequestError,
  createActivationWorkspace,
  getActivationWorkspace,
  invokeActivationWorkspaceAction,
  resolveOnboardingApiUrl,
} from "./onboardingClient.js";

test("onboarding client creates a workspace with scoped bearer and idempotency headers", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return Response.json({
      data: {
        workspaceId: "workspace-1",
        domain: "example.com",
        stage: "draft",
        readiness: {},
        reasonCodes: ["provider_not_connected"],
        progress: { completed: 0, total: 8 },
        nextAction: { code: "connect_provider", href: null, blockingReasonCodes: ["provider_not_connected"] },
        version: 1,
      },
    });
  };

  const result = await createActivationWorkspace(
    { domain: "example.com", auditArtifactId: "audit-1" },
    {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "connector-token",
      idempotencyKey: "request-1",
      fetchImpl,
    },
  );

  assert.deepEqual(requests.map(({ url }) => url), [
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces",
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/workspace-1/audit-artifacts",
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/workspace-1/status",
  ]);
  const headers = new Headers(requests[0]?.init?.headers);
  assert.equal(headers.get("authorization"), "Bearer connector-token");
  assert.equal(headers.get("idempotency-key"), "request-1");
  assert.equal(result.workspaceId, "workspace-1");
  assert.equal(result.idempotencyKey, "request-1");
  assert.equal(result.nextAction?.code, "connect_provider");
});

test("onboarding retries one unauthorized mutation with its original idempotency key", async () => {
  const keys: string[] = [];
  let calls = 0;
  const provider = {
    async getAccessToken() { return "expired-token"; },
    async refreshAccessToken() { return "fresh-token"; },
  };
  const fetchImpl: typeof fetch = async (_input, init) => {
    keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
    calls += 1;
    if (calls === 1) return Response.json({ error: { code: "invalid_token", message: "expired" } }, { status: 401 });
    return Response.json({ data: calls === 2
      ? { workspaceId: "workspace-1", version: 1 }
      : {
          workspaceId: "workspace-1", domain: "example.com", stage: "draft", readiness: {}, reasonCodes: [],
          progress: { completed: 0, total: 8 }, nextAction: { code: "connect_provider", href: null, blockingReasonCodes: [] }, version: 1,
        } });
  };
  await createActivationWorkspace({ domain: "example.com" }, {
    apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1", accessTokenProvider: provider, idempotencyKey: "retry-1", fetchImpl,
  });
  assert.equal(keys[0], "retry-1");
  assert.equal(keys[1], "retry-1");
});

test("onboarding client maps public actions to purpose-built backend routes", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    urls.push(String(input));
    if (String(input).endsWith("/preflight")) {
      return Response.json({
        data: {
          workspaceId: "0123456789abcdef01234567",
          contractVersion: "1.0",
          passed: true,
          reasonCodes: [],
        },
      });
    }
    return Response.json({
      data: {
        workspaceId: "0123456789abcdef01234567",
        domain: "example.com",
        stage: "draft",
        readiness: {},
        reasonCodes: [],
        progress: { completed: 1, total: 8 },
        nextAction: { code: "run_preflight", href: null, blockingReasonCodes: [] },
        version: 2,
      },
    });
  };

  await getActivationWorkspace("0123456789abcdef01234567", {
    apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
    accessToken: "token",
    fetchImpl,
  });
  await invokeActivationWorkspaceAction("0123456789abcdef01234567", "run_preflight", {}, {
    apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
    accessToken: "token",
    fetchImpl,
  });

  assert.deepEqual(urls, [
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/0123456789abcdef01234567/status",
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/0123456789abcdef01234567/preflight",
    "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/0123456789abcdef01234567/status",
  ]);
});

test("onboarding client rejects an unsupported contract version on a mutation acknowledgement", async () => {
  await assert.rejects(
    invokeActivationWorkspaceAction("workspace-1", "run_preflight", {}, {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
      fetchImpl: async () => Response.json({
        data: { workspaceId: "workspace-1", contractVersion: "2.0", passed: true },
      }),
    }),
    /unsupported contract version/i,
  );
});

test("onboarding client keeps the provider in the import route and sends the exact backend body", async () => {
  const requests: Array<{ url: string; body: unknown }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({
      url: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    return Response.json({
      data: {
        workspaceId: "0123456789abcdef01234567",
        domain: "example.com",
        stage: "draft",
        readiness: {},
        reasonCodes: [],
        progress: { completed: 2, total: 8 },
        nextAction: { code: "review_recommendations", href: null, blockingReasonCodes: [] },
        version: 3,
      },
    });
  };

  await invokeActivationWorkspaceAction(
    "0123456789abcdef01234567",
    "import_provider_units",
    { provider: "gam", expectedVersion: 2 },
    {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
      fetchImpl,
    },
  );

  assert.deepEqual(requests[0], {
    url: "https://onboarding.sulvo.test/api/onboarding/v1/workspaces/0123456789abcdef01234567/providers/gam/import",
    body: { expectedVersion: 2 },
  });
});

test("onboarding client rejects a mutation without an expected version before fetching", async () => {
  const fetchImpl = async () => {
    throw new Error("must not fetch");
  };
  await assert.rejects(
    invokeActivationWorkspaceAction(
      "0123456789abcdef01234567",
      "import_provider_units",
      { provider: "gam" },
      {
        apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
        accessToken: "token",
        fetchImpl,
      },
    ),
    /expectedVersion must be a positive integer/,
  );
});

test("onboarding client rejects an empty or oversized placement plan before fetching", async () => {
  const fetchImpl = async () => {
    throw new Error("must not fetch");
  };
  for (const placements of [[], Array.from({ length: 51 }, (_, index) => ({ key: `p-${index}` }))]) {
    await assert.rejects(
      invokeActivationWorkspaceAction(
        "0123456789abcdef01234567",
        "save_placement_plan",
        { expectedVersion: 1, payload: { placements } },
        {
          apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
          accessToken: "token",
          fetchImpl,
        },
      ),
      /from 1 to 50 placements/,
    );
  }
});

test("onboarding client rejects unknown actions instead of dispatching a generic backend action", async () => {
  await assert.rejects(
    invokeActivationWorkspaceAction("0123456789abcdef01234567", "invented_action", {}, {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
    }),
    /Unknown onboarding action/,
  );
});

test("onboarding client surfaces structured backend errors", async () => {
  const fetchImpl: typeof fetch = async () =>
    Response.json(
      { error: { code: "workspace_conflict", message: "The workspace changed; reload and retry." } },
      { status: 409 },
    );

  await assert.rejects(
    getActivationWorkspace("workspace-1", {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
      fetchImpl,
    }),
    (error: unknown) => {
      if (!(error instanceof OnboardingRequestError)) return false;
      assert.equal(error.status, 409);
      assert.equal(error.code, "workspace_conflict");
      return true;
    },
  );
});

test("onboarding client rejects a deployed mutation response without an acknowledgement", async () => {
  await assert.rejects(
    invokeActivationWorkspaceAction("workspace-1", "run_preflight", {}, {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
      fetchImpl: async () => Response.json({ data: { queued: true } }),
    }),
    /did not acknowledge/,
  );
});

test("onboarding client reads flat deployed error envelopes", async () => {
  await assert.rejects(
    getActivationWorkspace("workspace-1", {
      apiUrl: "https://onboarding.sulvo.test/api/onboarding/v1",
      accessToken: "token",
      fetchImpl: async () => Response.json({ code: "workspace_missing", message: "Workspace no longer exists." }, { status: 404 }),
    }),
    (error: unknown) => error instanceof OnboardingRequestError && error.code === "workspace_missing" && /no longer exists/.test(error.message),
  );
});

test("onboarding client requires https outside loopback and never accepts embedded credentials", () => {
  assert.throws(() => resolveOnboardingApiUrl("http://example.com/api/onboarding/v1"));
  assert.throws(() => resolveOnboardingApiUrl("https://user:password@example.com/api/onboarding/v1"));
  assert.equal(resolveOnboardingApiUrl("http://127.0.0.1:3000/api/onboarding/v1").href, "http://127.0.0.1:3000/api/onboarding/v1/");
});
