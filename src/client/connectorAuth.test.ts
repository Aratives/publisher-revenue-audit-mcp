import test from "node:test";
import assert from "node:assert/strict";

import {
  ConnectorAuthorizationError,
  beginConnectorBrowserAuthorization,
  beginConnectorDeviceAuthorization,
  loginWithConnectorBrowserAuthorization,
  pollConnectorDeviceAuthorization,
  refreshConnectorAuthorization,
  resolveAuthorizationServerUrl,
} from "./connectorAuth.js";

test("connector authorization defaults to the registered Surge issuer", () => {
  assert.equal(
    resolveAuthorizationServerUrl().href,
    "https://surge.sulvo.com/connector/oauth",
  );
});

test("connector device authorization discovers endpoints and returns the verification URL", async () => {
  const calls: Array<{ url: string; body?: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.includes(".well-known/oauth-authorization-server")) {
      return Response.json({
        issuer: "https://connect.sulvo.test",
        token_endpoint: "https://connect.sulvo.test/token",
        device_authorization_endpoint: "https://connect.sulvo.test/device_authorization",
      });
    }
    return Response.json({
      device_code: "device-1",
      user_code: "ABCD-EFGH",
      verification_uri: "https://connect.sulvo.test/device",
      verification_uri_complete: "https://connect.sulvo.test/device?user_code=ABCD-EFGH",
      expires_in: 600,
      interval: 1,
    });
  };

  const grant = await beginConnectorDeviceAuthorization(
    { scopes: ["onboarding:read", "onboarding:write"] },
    { authorizationServerUrl: "https://connect.sulvo.test", fetchImpl },
  );

  assert.equal(grant.userCode, "ABCD-EFGH");
  assert.equal(grant.verificationUriComplete, "https://connect.sulvo.test/device?user_code=ABCD-EFGH");
  assert.equal(calls[1]?.url, "https://connect.sulvo.test/device_authorization");
  assert.match(calls[1]?.body ?? "", /scope=onboarding%3Aread\+onboarding%3Awrite/);
});

test("connector refresh rotates the refresh token", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    if (String(input).includes(".well-known")) {
      return Response.json({
        issuer: "https://connect.sulvo.test",
        token_endpoint: "https://connect.sulvo.test/token",
        device_authorization_endpoint: "https://connect.sulvo.test/device_authorization",
      });
    }
    return Response.json({
      access_token: "access-2",
      refresh_token: "refresh-2",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "onboarding:read",
    });
  };
  const refreshed = await refreshConnectorAuthorization(
    {
      accessToken: "access-1",
      refreshToken: "refresh-1",
      tokenType: "Bearer",
      expiresAt: Date.now() - 1,
      scopes: ["onboarding:read"],
    },
    { authorizationServerUrl: "https://connect.sulvo.test", fetchImpl },
  );
  assert.equal(refreshed.accessToken, "access-2");
  assert.equal(refreshed.refreshToken, "refresh-2");
});

test("connector device polling handles pending and returns scoped tokens", async () => {
  let polls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/.well-known/oauth-authorization-server")) {
      return Response.json({
        issuer: "https://connect.sulvo.test",
        token_endpoint: "https://connect.sulvo.test/token",
        device_authorization_endpoint: "https://connect.sulvo.test/device_authorization",
      });
    }
    polls += 1;
    if (polls === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
    return Response.json({
      access_token: "access-1",
      refresh_token: "refresh-1",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "onboarding:read onboarding:write",
    });
  };

  const tokens = await pollConnectorDeviceAuthorization(
    {
      deviceCode: "device-1",
      userCode: "ABCD-EFGH",
      verificationUri: "https://connect.sulvo.test/device",
      expiresAt: Date.now() + 60_000,
      intervalSeconds: 1,
      clientId: "publisher-revenue-audit-cli",
      authorizationServerUrl: "https://connect.sulvo.test/",
    },
    { fetchImpl, sleep: async () => {} },
  );

  assert.equal(tokens.accessToken, "access-1");
  assert.equal(tokens.refreshToken, "refresh-1");
  assert.equal(polls, 2);
});

test("connector device polling surfaces denial without leaking response details", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    if (String(input).includes(".well-known")) {
      return Response.json({
        issuer: "https://connect.sulvo.test",
        token_endpoint: "https://connect.sulvo.test/token",
        device_authorization_endpoint: "https://connect.sulvo.test/device_authorization",
      });
    }
    return Response.json({ error: "access_denied" }, { status: 400 });
  };

  await assert.rejects(
    pollConnectorDeviceAuthorization(
      {
        deviceCode: "device-1",
        userCode: "ABCD-EFGH",
        verificationUri: "https://connect.sulvo.test/device",
        expiresAt: Date.now() + 60_000,
        intervalSeconds: 1,
        clientId: "publisher-revenue-audit-cli",
        authorizationServerUrl: "https://connect.sulvo.test/",
      },
      { fetchImpl, sleep: async () => {} },
    ),
    (error: unknown) => error instanceof ConnectorAuthorizationError && error.code === "access_denied",
  );
});

test("connector browser authorization uses standards-first discovery and loopback PKCE", async () => {
  const calls: string[] = [];
  const grant = await beginConnectorBrowserAuthorization("http://127.0.0.1:48123/oauth/callback", {}, {
    authorizationServerUrl: "https://connect.sulvo.test/connector/oauth",
    fetchImpl: async (input) => {
      calls.push(String(input));
      return Response.json({
        issuer: "https://connect.sulvo.test/connector/oauth",
        authorization_endpoint: "https://connect.sulvo.test/authorize",
        token_endpoint: "https://connect.sulvo.test/token",
      });
    },
  });
  assert.equal(calls[0], "https://connect.sulvo.test/.well-known/oauth-authorization-server/connector/oauth");
  const authorization = new URL(grant.authorizationUrl);
  assert.equal(authorization.searchParams.get("redirect_uri"), "http://127.0.0.1:48123/oauth/callback");
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.match(grant.codeVerifier, /^[A-Za-z0-9_-]{43,128}$/);
});

test("connector browser login accepts only the matching loopback callback and exchanges PKCE code", async () => {
  const tokens = await loginWithConnectorBrowserAuthorization({}, {
    authorizationServerUrl: "https://connect.sulvo.test",
    fetchImpl: async (input) => String(input).includes(".well-known")
      ? Response.json({ issuer: "https://connect.sulvo.test", authorization_endpoint: "https://connect.sulvo.test/authorize", token_endpoint: "https://connect.sulvo.test/token" })
      : Response.json({ access_token: "access-browser", refresh_token: "refresh-browser", token_type: "Bearer", expires_in: 3600, scope: "onboarding:read onboarding:write" }),
    openBrowser: async (authorizationUrl) => {
      const authorization = new URL(authorizationUrl);
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.searchParams.set("code", "browser-code");
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      await fetch(callback);
    },
  });
  assert.equal(tokens.accessToken, "access-browser");
});

test("connector browser login uses the redirect URI registered by Surge", async () => {
  let redirectUri = "";
  await loginWithConnectorBrowserAuthorization({}, {
    authorizationServerUrl: "https://connect.sulvo.test",
    fetchImpl: async (input) => String(input).includes(".well-known")
      ? Response.json({ issuer: "https://connect.sulvo.test", authorization_endpoint: "https://connect.sulvo.test/authorize", token_endpoint: "https://connect.sulvo.test/token" })
      : Response.json({ access_token: "access-browser", refresh_token: "refresh-browser", token_type: "Bearer", expires_in: 3600, scope: "onboarding:read onboarding:write" }),
    openBrowser: async (authorizationUrl) => {
      const authorization = new URL(authorizationUrl);
      redirectUri = authorization.searchParams.get("redirect_uri") ?? "";
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", "browser-code");
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      await fetch(callback);
    },
  });
  assert.equal(redirectUri, "http://127.0.0.1:8787/callback");
});
