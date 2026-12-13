import { randomBytes } from "node:crypto";

/** Base62: safe in a URL path without encoding, unambiguous to copy. */
export const CODE_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** 62^8 ≈ 2.2e14 codes: guessing a live code by brute force is impractical under the rate limit. */
export const CODE_LENGTH = 8;

/** Returns `size` random bytes. The default is the OS CSPRNG; tests pass a fake. */
export type RandomBytes = (size: number) => Uint8Array;

// 248 = 4 * 62. Bytes at or above it are dropped: using `byte % 62` on them would make
// the first 8 characters more likely than the rest (modulo bias).
const UNBIASED_LIMIT = 256 - (256 % CODE_ALPHABET.length);

export function generateCode(random: RandomBytes = randomBytes): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    for (const byte of random(CODE_LENGTH - code.length)) {
      if (byte < UNBIASED_LIMIT) {
        code += CODE_ALPHABET.charAt(byte % CODE_ALPHABET.length);
      }
    }
  }
  return code;
}

const CODE_PATTERN = new RegExp(`^[0-9a-zA-Z]{${String(CODE_LENGTH)}}$`);

/** Checked before any lookup, so odd input (paths, encodings, huge strings) never reaches storage. */
export function isValidCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}
