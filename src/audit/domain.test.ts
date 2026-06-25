import test from "node:test";
import assert from "node:assert/strict";

import { assertPublicResolvedAddresses, isPrivateOrReservedAddress, normalizeTarget, UnsafeTargetError } from "./domain.js";

test("normalizeTarget accepts and normalizes public domains", () => {
  const target = normalizeTarget("Example.COM/path?x=1");
  assert.equal(target.hostname, "example.com");
  assert.equal(target.origin, "https://example.com");
  assert.equal(target.homepageUrl, "https://example.com/");
  assert.equal(target.adsTxtUrl, "https://example.com/ads.txt");

  assert.equal(normalizeTarget("http://example.com:80").origin, "http://example.com");
  assert.equal(normalizeTarget("https://example.com:443").origin, "https://example.com");
});

test("normalizeTarget rejects unsafe local and internal targets", () => {
  assert.throws(() => normalizeTarget("localhost"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("internal-host"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("127.0.0.1"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("::ffff:127.0.0.1"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("ftp://example.com"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("https://example.com:8443"), UnsafeTargetError);
  assert.throws(() => normalizeTarget("http://example.com:8080"), UnsafeTargetError);
});

test("assertPublicResolvedAddresses caps how many resolved addresses it returns", () => {
  const records = [
    { address: "93.184.216.34", family: 4 },
    { address: "93.184.216.35", family: 4 },
    { address: "93.184.216.36", family: 4 },
    { address: "93.184.216.37", family: 4 },
    { address: "93.184.216.38", family: 4 },
  ];
  const resolved = assertPublicResolvedAddresses("example.com", records);
  assert.equal(resolved.length, 3);
  assert.deepEqual(
    resolved.map((record) => record.address),
    ["93.184.216.34", "93.184.216.35", "93.184.216.36"],
  );
});

test("assertPublicResolvedAddresses validates every record before capping", () => {
  // A private address beyond the cap must still be rejected — capping must never let
  // an unsafe trailing record slip past the SSRF check.
  const records = [
    { address: "93.184.216.34", family: 4 },
    { address: "93.184.216.35", family: 4 },
    { address: "93.184.216.36", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ];
  assert.throws(() => assertPublicResolvedAddresses("example.com", records), UnsafeTargetError);
});

test("isPrivateOrReservedAddress identifies private and public addresses", () => {
  assert.equal(isPrivateOrReservedAddress("10.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("172.16.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("192.168.1.10"), true);
  assert.equal(isPrivateOrReservedAddress("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("169.254.1.1"), true);
  assert.equal(isPrivateOrReservedAddress("192.0.2.1"), true);
  assert.equal(isPrivateOrReservedAddress("198.51.100.1"), true);
  assert.equal(isPrivateOrReservedAddress("203.0.113.1"), true);
  assert.equal(isPrivateOrReservedAddress("::127.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("::7f00:1"), true);
  assert.equal(isPrivateOrReservedAddress("::8.8.8.8"), true);
  assert.equal(isPrivateOrReservedAddress("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("::ffff:10.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("::ffff:192.168.1.10"), true);
  assert.equal(isPrivateOrReservedAddress("2001:db8::1"), true);
  assert.equal(isPrivateOrReservedAddress("64:ff9b::7f00:1"), true);
  assert.equal(isPrivateOrReservedAddress("fec0::1"), true);
  assert.equal(isPrivateOrReservedAddress("8.8.8.8"), false);
  assert.equal(isPrivateOrReservedAddress("2606:4700:4700::1111"), false);
});

test("assertPublicResolvedAddresses rejects rebinding to private or reserved addresses", () => {
  assert.throws(
    () => assertPublicResolvedAddresses("example.com", [{ address: "127.0.0.1", family: 4 }]),
    UnsafeTargetError,
  );
  assert.throws(
    () => assertPublicResolvedAddresses("example.com", [{ address: "::127.0.0.1", family: 6 }]),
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
