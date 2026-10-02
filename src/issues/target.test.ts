import test from "node:test";
import assert from "node:assert/strict";

import {
  isPrivateOrReservedAddress,
  isUnsafeLiteralHost,
  publicOnlyLookup,
  rejectPrivateTarget,
  UnsafeIssueTargetError,
} from "./target.js";

test("isPrivateOrReservedAddress catches mapped, NAT64, link-local, ULA, and multicast IPv6", () => {
  for (const address of [
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "::ffff:127.0.0.1",
    "64:ff9b::a00:1",
    "fe80::1",
    "febf::1",
    "fd00::1",
    "::1",
    "ff02::1",
    "2001:db8::1",
  ]) {
    assert.equal(isPrivateOrReservedAddress(address), true, address);
  }
  for (const address of ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c", "::ffff:93.184.215.14"]) {
    assert.equal(isPrivateOrReservedAddress(address), false, address);
  }
});

test("isUnsafeLiteralHost flags private IP literals, including bracketed IPv6", () => {
  assert.equal(isUnsafeLiteralHost("10.0.0.5"), true);
  assert.equal(isUnsafeLiteralHost("169.254.169.254"), true);
  assert.equal(isUnsafeLiteralHost("[::1]"), true);
  assert.equal(isUnsafeLiteralHost("93.184.215.14"), false);
  assert.equal(isUnsafeLiteralHost("example.com"), false);
});

test("publicOnlyLookup refuses a host that resolves to loopback", async () => {
  const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    publicOnlyLookup("localhost", {}, (err) => resolve(err));
  });
  assert.equal(error?.code, "EUNSAFEADDRESS");
  assert.ok(error instanceof UnsafeIssueTargetError);
});

test("rejectPrivateTarget throws for a loopback name and stays quiet when DNS fails", async () => {
  await assert.rejects(rejectPrivateTarget("localhost"), UnsafeIssueTargetError);
  await rejectPrivateTarget("no-such-host-zq8x7.invalid");
});
