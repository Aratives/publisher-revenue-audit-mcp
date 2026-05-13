import test from "node:test";
import assert from "node:assert/strict";

import { assertPublicResolvedAddresses, isPrivateOrReservedAddress, normalizeTarget, UnsafeTargetError } from "./domain.js";

test("normalizeTarget accepts and normalizes public domains", () => {
  const target = normalizeTarget("Example.COM/path?x=1");
  assert.equal(target.hostname, "example.com");
  assert.equal(target.origin, "https://example.com");
  assert.equal(target.homepageUrl, "https://example.com/");
  assert.equal(target.adsTxtUrl, "https://example.com/ads.txt");
});

test("normalizeTarget rejects unsafe local and internal targets", () => {
  assert.throws(() => normalizeTarget("localhost"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("internal-host"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("127.0.0.1"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("ftp://example.com"), UnsafeTargetError);
});

test("isPrivateOrReservedAddress identifies private and public addresses", () => {
  assert.equal(isPrivateOrReservedAddress("10.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("172.16.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("192.168.1.10"), true);
  assert.equal(isPrivateOrReservedAddress("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("169.254.1.1"), true);
  assert.equal(isPrivateOrReservedAddress("8.8.8.8"), false);
});

test("assertPublicResolvedAddresses rejects rebinding to private or reserved addresses", () => {
  assert.throws(
    () => assertPublicResolvedAddresses("example.com", [{ address: "127.0.0.1", family: 4 }]),
    UnsafeTargetError,
  );
  assert.throws(
    () =>
      assertPublicResolvedAddresses("example.com", [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ]),
    UnsafeTargetError,
  );
  assert.deepEqual(assertPublicResolvedAddresses("example.com", [{ address: "93.184.216.34", family: 4 }]), [
    { address: "93.184.216.34", family: 4 },
  ]);
});
