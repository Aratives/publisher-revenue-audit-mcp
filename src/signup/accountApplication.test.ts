import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  MAX_SIGNUP_UPLOAD_FILES_PER_FIELD,
  MAX_SIGNUP_UPLOAD_BYTES,
  MAX_SIGNUP_UPLOAD_TOTAL_BYTES,
  SulvoAccountApplicationError,
  applyForSulvoAccount,
  createSulvoSignupAccount,
  formatSulvoAccountApplicationResult,
  getSulvoSignupAdsTxt,
  getSulvoSignupStatus,
  normalizeSignupDomain,
  resolveSignupApiBaseUrl,
  submitSulvoSignupDocuments,
  updateSulvoSignupCompany,
  verifySulvoSignupAdsTxt,
} from "./accountApplication.js";

test("applyForSulvoAccount verifies domain and submits signup lead", async () => {
  const calls: Array<{ url: string; method?: string; body?: unknown; authorization?: unknown }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      authorization: (init?.headers as Record<string, string>).authorization,
    });

    if (String(url).includes("/verify-domain")) {
      return new Response(JSON.stringify({ data: { valid: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await applyForSulvoAccount(
    {
      email: "Publisher@Example.com",
      domain: "https://www.example.com/articles",
    },
    {
      apiUrl: "https://signupapi.sulvo.test/v0",
      fetchImpl,
    },
  );

  assert.equal(result.status, "submitted");
  assert.equal(result.email, "publisher@example.com");
  assert.equal(result.domain, "example.com");
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST"]);
  assert.equal(calls[0]?.url, "https://signupapi.sulvo.test/v0/verify-domain?domain=example.com");
  assert.deepEqual(calls[1]?.body, {
    email: "publisher@example.com",
    domain: "example.com",
    platform: "sulvo",
  });
  assert.equal(calls[1]?.authorization, undefined);
});

test("applyForSulvoAccount returns domain_unavailable without posting signup", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (url) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ data: { valid: false } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await applyForSulvoAccount(
    { email: "publisher@example.com", domain: "example.com" },
    { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
  );

  assert.equal(result.status, "domain_unavailable");
  assert.equal(urls.length, 1);
});

test("createSulvoSignupAccount posts the full account payload", async () => {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (String(url).includes("/verify-domain")) {
      return new Response(JSON.stringify({ data: { valid: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: { userId: "abc123", hasUnblockerTrial: false } }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await createSulvoSignupAccount(
    {
      email: "publisher@example.com",
      domain: "example.com",
      monthlyPageviews: 125000,
      firstName: "Jane",
      lastName: "Doe",
      password: "secret1",
      phone: "+15551234567",
      utmSource: "audit-cli",
    },
    { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
  );

  assert.equal(result.status, "account_created");
  assert.equal(result.userId, "abc123");
  assert.deepEqual(calls[1]?.body, {
    mixpanelId: "",
    email: "publisher@example.com",
    firstName: "Jane",
    lastName: "Doe",
    phone: "+15551234567",
    password: "secret1",
    platform: "sulvo",
    domain: "example.com",
    traffic: 125000,
    utmSource: "audit-cli",
    utmMedium: "",
    utmContent: "",
  });
});

test("updateSulvoSignupCompany sends optional company fields", async () => {
  let receivedBody: unknown;
  const fetchImpl: typeof fetch = async (_url, init) => {
    receivedBody = JSON.parse(String(init?.body));
    return new Response(null, { status: 204 });
  };

  const result = await updateSulvoSignupCompany(
    {
      userId: "abc123",
      website: "https://www.example.com/about",
      country: "United States",
      monthlyAdRevenue: 5000,
    },
    { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
  );

  assert.equal(result.status, "company_updated");
  assert.deepEqual(receivedBody, {
    userId: "abc123",
    website: "example.com",
    country: "United States",
    monthlyAdRevenue: 5000,
  });
});

test("getSulvoSignupAdsTxt and verifySulvoSignupAdsTxt map signup API responses", async () => {
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("/ads-txt/verify")) {
      return new Response(JSON.stringify({ data: { adsTxtVerified: false, reason: "MISSING_BUYERS_WITH_USER_ID" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: { requiredLines: ["sulvo.com, 1, DIRECT"], optionalLines: ["google.com, pub-1, RESELLER"] } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const lines = await getSulvoSignupAdsTxt("abc123", { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl });
  assert.equal(lines.status, "ads_txt_lines");
  assert.match(lines.adsTxt, /sulvo\.com/);

  const verification = await verifySulvoSignupAdsTxt("abc123", {
    apiUrl: "https://signupapi.sulvo.test/v0",
    fetchImpl,
  });
  assert.equal(verification.status, "ads_txt_not_verified");
  assert.equal(verification.reason, "MISSING_BUYERS_WITH_USER_ID");
});

test("submitSulvoSignupDocuments sends multipart files", async () => {
  let receivedBody: unknown;
  let receivedContentType: unknown;
  const fetchImpl: typeof fetch = async (_url, init) => {
    receivedBody = init?.body;
    receivedContentType = (init?.headers as Record<string, string>)["content-type"];
    return new Response(JSON.stringify({ data: { adsTxtVerified: true, autoDenied: false } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await submitSulvoSignupDocuments(
    {
      userId: "abc123",
      adsenseFiles: ["test/fixtures/ads-good.txt"],
      earningsFiles: ["test/fixtures/ads-problem.txt"],
      createTaglessUnit: true,
    },
    { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
  );

  assert.equal(result.status, "documents_submitted");
  assert.ok(receivedBody instanceof FormData);
  assert.equal(receivedContentType, undefined);
});

test("submitSulvoSignupDocuments rejects duplicate and excessive upload inputs before any network call", async () => {
  await assert.rejects(
    () =>
      submitSulvoSignupDocuments(
        {
          userId: "abc123",
          adsenseFiles: Array.from({ length: MAX_SIGNUP_UPLOAD_FILES_PER_FIELD + 1 }, (_, index) => `missing-${index}.txt`),
          earningsFiles: ["test/fixtures/ads-problem.txt"],
          createTaglessUnit: false,
        },
        { apiUrl: "https://signupapi.sulvo.test/v0" },
      ),
    /at most/,
  );

  await assert.rejects(
    () =>
      submitSulvoSignupDocuments(
        {
          userId: "abc123",
          adsenseFiles: ["test/fixtures/ads-good.txt"],
          earningsFiles: ["test/fixtures/ads-good.txt"],
          createTaglessUnit: false,
        },
        { apiUrl: "https://signupapi.sulvo.test/v0" },
      ),
    /provided more than once/,
  );
});

test("submitSulvoSignupDocuments rejects aggregate upload size before reading the whole batch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sulvo-signup-upload-"));
  try {
    const first = path.join(dir, "first.bin");
    const second = path.join(dir, "second.bin");
    const third = path.join(dir, "third.bin");
    await truncateFile(first, 15_000_000);
    await truncateFile(second, 15_000_000);
    await truncateFile(third, 1);

    await assert.rejects(
      () =>
        submitSulvoSignupDocuments(
          {
            userId: "abc123",
            adsenseFiles: [first, third],
            earningsFiles: [second],
            createTaglessUnit: false,
          },
          { apiUrl: "https://signupapi.sulvo.test/v0" },
        ),
      new RegExp(`exceeds ${MAX_SIGNUP_UPLOAD_TOTAL_BYTES}`),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("submitSulvoSignupDocuments rejects per-file upload size before reading files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sulvo-signup-upload-"));
  try {
    const oversized = path.join(dir, "oversized.pdf");
    await truncateFile(oversized, MAX_SIGNUP_UPLOAD_BYTES + 1);

    await assert.rejects(
      () =>
        submitSulvoSignupDocuments(
          {
            userId: "abc123",
            adsenseFiles: [oversized],
            earningsFiles: ["test/fixtures/ads-problem.txt"],
            createTaglessUnit: false,
          },
          { apiUrl: "https://signupapi.sulvo.test/v0" },
        ),
      new RegExp(`exceeds ${MAX_SIGNUP_UPLOAD_BYTES}`),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("submitSulvoSignupDocuments confines uploads to uploadRoot when one is set", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sulvo-signup-root-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "sulvo-signup-outside-"));
  try {
    const insideA = path.join(root, "inside-a.pdf");
    const insideB = path.join(root, "inside-b.pdf");
    const outsideFile = path.join(outside, "outside.pdf");
    await truncateFile(insideA, 64);
    await truncateFile(insideB, 64);
    await truncateFile(outsideFile, 64);

    // A file outside the configured root is rejected before any network call.
    await assert.rejects(
      () =>
        submitSulvoSignupDocuments(
          {
            userId: "abc123",
            adsenseFiles: [outsideFile],
            earningsFiles: [insideB],
            createTaglessUnit: false,
          },
          { apiUrl: "https://signupapi.sulvo.test/v0", uploadRoot: root },
        ),
      /escapes the allowed upload root/,
    );

    // Files inside the root pass confinement and reach the upload call.
    let uploaded = false;
    const fetchImpl: typeof fetch = async () => {
      uploaded = true;
      return new Response(JSON.stringify({ data: { adsTxtVerified: true, autoDenied: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const result = await submitSulvoSignupDocuments(
      {
        userId: "abc123",
        adsenseFiles: [insideA],
        earningsFiles: [insideB],
        createTaglessUnit: false,
      },
      { apiUrl: "https://signupapi.sulvo.test/v0", uploadRoot: root, fetchImpl },
    );
    assert.equal(uploaded, true);
    assert.equal(result.status, "documents_submitted");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("getSulvoSignupStatus reports the missing backend status route honestly", async () => {
  const result = await getSulvoSignupStatus("abc123");

  assert.equal(result.status, "status_unavailable");
  assert.equal(result.userId, "abc123");
  assert.match(result.message, /does not expose/);
});

test("applyForSulvoAccount surfaces signup validation errors", async () => {
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("/verify-domain")) {
      return new Response(JSON.stringify({ data: { valid: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        error: {
          status: 422,
          validations: [{ message: '"domain" failed root-domain validation' }],
        },
      }),
      {
        status: 422,
        headers: { "content-type": "application/json" },
      },
    );
  };

  await assert.rejects(
    () =>
      applyForSulvoAccount(
        { email: "publisher@example.com", domain: "blog.example.com" },
        { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
      ),
    /root-domain validation/,
  );
});

test("applyForSulvoAccount times out stalled response bodies", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(neverClosingStream(), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  await assert.rejects(
    () =>
      applyForSulvoAccount(
        { email: "publisher@example.com", domain: "example.com" },
        {
          apiUrl: "https://signupapi.sulvo.test/v0",
          fetchImpl,
          timeoutMs: 1000,
        },
      ),
    /timed out after 1000ms/,
  );
});

test("applyForSulvoAccount rejects oversized response bodies", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ data: { valid: true } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  await assert.rejects(
    () =>
      applyForSulvoAccount(
        { email: "publisher@example.com", domain: "example.com" },
        {
          apiUrl: "https://signupapi.sulvo.test/v0",
          fetchImpl,
          maxResponseBytes: 10,
        },
      ),
    /exceeded 10 bytes/,
  );
});

test("formatSulvoAccountApplicationResult supports markdown and JSON", () => {
  const result = {
    status: "submitted" as const,
    email: "publisher@example.com",
    domain: "example.com",
    completedAt: "2026-06-15T00:00:00.000Z",
    message: "Submitted.",
    nextSteps: ["Wait for approval."],
  };

  assert.match(formatSulvoAccountApplicationResult(result), /# Sulvo Signup/);
  assert.equal(JSON.parse(formatSulvoAccountApplicationResult(result, "json")).status, "submitted");
});

test("signup helpers validate API URL and normalize domains", () => {
  assert.equal(resolveSignupApiBaseUrl("https://signupapi.sulvo.test/v0/signup").href, "https://signupapi.sulvo.test/v0");
  assert.equal(resolveSignupApiBaseUrl("https://signupapi.sulvo.test/v0/signup/").href, "https://signupapi.sulvo.test/v0");
  assert.equal(normalizeSignupDomain("https://www.example.com/path"), "example.com");
  assert.throws(() => resolveSignupApiBaseUrl("http://signupapi.sulvo.test/v0"), SulvoAccountApplicationError);
  assert.throws(() => normalizeSignupDomain("localhost"), SulvoAccountApplicationError);
  assert.throws(() => normalizeSignupDomain("127.0.0.1"), SulvoAccountApplicationError);
  assert.throws(() => normalizeSignupDomain("10.0.0.1"), SulvoAccountApplicationError);
  assert.throws(() => normalizeSignupDomain("https://[::1]/"), SulvoAccountApplicationError);
  assert.throws(() => normalizeSignupDomain(".com"), SulvoAccountApplicationError); // empty leading label
  assert.throws(() => normalizeSignupDomain("example..com"), SulvoAccountApplicationError); // empty interior label
});

test("createSulvoSignupAccount sanitizes reflected response fields", async () => {
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("/verify-domain")) {
      return new Response(JSON.stringify({ data: { valid: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: { userId: " ab\ncd\t12 " } }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await createSulvoSignupAccount(
    {
      email: "publisher@example.com",
      domain: "example.com",
      monthlyPageviews: 1000,
      firstName: "Jane",
      lastName: "Doe",
      password: "secret1",
    },
    { apiUrl: "https://signupapi.sulvo.test/v0", fetchImpl },
  );

  assert.equal(result.userId, "abcd12"); // control chars + whitespace stripped
});

function neverClosingStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{"));
    },
    cancel() {
      return undefined;
    },
  });
}

async function truncateFile(filePath: string, size: number): Promise<void> {
  const handle = await open(filePath, "w");
  try {
    await handle.truncate(size);
  } finally {
    await handle.close();
  }
}
