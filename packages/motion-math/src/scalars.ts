// SPDX-License-Identifier: MIT
export function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(name + " must be finite");
  return value;
}

export function nonnegative(value: number, name: string): number {
  if (finite(value, name) < 0) throw new RangeError(name + " must be nonnegative");
  return value;
}

export function positive(value: number, name: string): number {
  if (finite(value, name) <= 0) throw new RangeError(name + " must be positive");
  return value;
}

export function unit(value: number, name = "progress"): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(name + " must be in [0, 1]");
  }
  return value;
}

export function uint32(value: number): number {
  if ((value >>> 0) !== value) throw new RangeError("seed must be a uint32");
  return value;
}

// Integer lattice hash in [0, 1). No generator or mutable seed.
export function hash01(index: number, seed: number): number {
  let bits = Math.imul(index, 0x9e3779b1) ^ seed;
  bits = Math.imul(bits ^ (bits >>> 16), 0x85ebca6b);
  bits = Math.imul(bits ^ (bits >>> 13), 0xc2b2ae35);
  return ((bits ^ (bits >>> 16)) >>> 0) / 0x100000000;
}
