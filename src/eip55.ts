/**
 * EIP-55 address checksum validation.
 *
 * Mirrors the copies the Boost installers and surge-back ship. Duplicated rather than
 * depended upon because this package's CLI is run via npx by publishers and the
 * installers are deliberately dependency-free; Node's sha3-256 is NOT keccak256 (the
 * padding byte differs), so it cannot be substituted.
 *
 * A shape-only 0x + 40 hex check accepts a transposed character, and USDC sent to the
 * resulting address is unrecoverable.
 */

const MASK = (1n << 64n) - 1n;

const ROUND_CONSTANTS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const ROTATION = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];

const rotl = (v: bigint, n: number): bigint =>
  n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK;

function keccakF(state: bigint[]): bigint[] {
  for (let round = 0; round < 24; round++) {
    const C: bigint[] = new Array(5);
    for (let x = 0; x < 5; x++) {
      C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    const D: bigint[] = new Array(5);
    for (let x = 0; x < 5; x++) D[x] = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= D[x];
    }

    const B: bigint[] = new Array(25).fill(0n);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(state[x + 5 * y], ROTATION[x][y]);
      }
    }

    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        state[x + 5 * y] =
          B[x + 5 * y] ^ (~B[((x + 1) % 5) + 5 * y] & B[((x + 2) % 5) + 5 * y] & MASK);
      }
    }

    state[0] ^= ROUND_CONSTANTS[round];
  }
  return state;
}

/** keccak256 (Ethereum variant: pad10*1 with 0x01, not SHA-3's 0x06). */
export function keccak256(bytes: Uint8Array, padByte = 0x01): string {
  const RATE = 136;
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / RATE) * RATE);
  padded.set(bytes);
  padded[bytes.length] = padByte;
  padded[padded.length - 1] |= 0x80;

  const state: bigint[] = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += RATE) {
    for (let i = 0; i < RATE / 8; i++) {
      let lane = 0n;
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[offset + i * 8 + b]);
      state[i] ^= lane;
    }
    keccakF(state);
  }

  let out = "";
  for (let i = 0; i < 4; i++) {
    for (let b = 0; b < 8; b++) {
      out += ((state[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, "0");
    }
  }
  return out;
}

/** EIP-55 mixed-case checksum form of a 0x-prefixed address. */
export function toChecksumAddress(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, "");
  const hash = keccak256(new TextEncoder().encode(lower));
  let out = "0x";
  for (let i = 0; i < lower.length; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

export type ReceiverCheck =
  | { ok: true; address: string; checksummed: boolean }
  | { ok: false; reason: string; suggestion?: string };

export function validateReceiver(raw: string): ReceiverCheck {
  const address = String(raw || "").trim();
  if (!address) return { ok: false, reason: "empty" };
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return { ok: false, reason: "Expected 0x followed by exactly 40 hex characters" };
  }
  if (/^0x0{40}$/i.test(address)) {
    return { ok: false, reason: "That is the zero address — payments sent there are burned" };
  }
  const body = address.slice(2);
  const isMixedCase = /[a-f]/.test(body) && /[A-F]/.test(body);
  // All-lower / all-upper carries no checksum, so there is nothing to verify.
  if (!isMixedCase) return { ok: true, address, checksummed: false };

  const expected = toChecksumAddress(address);
  if (expected !== address) {
    return {
      ok: false,
      reason: "EIP-55 checksum does not match — the address looks mistyped",
      suggestion: expected,
    };
  }
  return { ok: true, address, checksummed: true };
}
