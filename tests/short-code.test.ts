import { describe, expect, it } from "vitest";
import { CODE_ALPHABET, CODE_LENGTH, generateCode, isValidCode } from "../src/domain/short-code.js";

/** A fake random source that hands out the given bytes in order. */
function bytesFrom(values: number[]) {
  let next = 0;
  return (size: number): Uint8Array => {
    const out = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      const value = values[next++];
      if (value === undefined) throw new Error("fake random source ran out of bytes");
      out[i] = value;
    }
    return out;
  };
}

describe("generateCode", () => {
  it("has 62 distinct URL-safe characters and 8 positions (62^8 ≈ 2.2e14 codes)", () => {
    expect(new Set(CODE_ALPHABET).size).toBe(62);
    expect(CODE_ALPHABET).toMatch(/^[0-9A-Za-z]+$/);
    expect(CODE_LENGTH).toBe(8);
  });

  it("maps each random byte to a character", () => {
    expect(generateCode(bytesFrom([0, 1, 2, 10, 36, 61, 62, 247]))).toBe("012aAZ0Z");
  });

  it("drops bytes 248-255 instead of using modulo, so no character is more likely than another", () => {
    const code = generateCode(bytesFrom([248, 255, 0, 1, 2, 3, 4, 5, 6, 7]));
    expect(code).toBe("01234567");
  });

  it("uses the operating system CSPRNG by default", () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) expect(isValidCode(code)).toBe(true);
  });
});

describe("isValidCode", () => {
  it("accepts exactly 8 alphanumeric characters", () => {
    expect(isValidCode("aZ09bY18")).toBe(true);
  });

  it.each(["", "abc", "abcdefghi", "abcd-efg", "abcd_efg", "abcd%2fg", "abcdefg\n", "ábcdefgh", "../../et"])(
    "rejects %j",
    (code) => {
      expect(isValidCode(code)).toBe(false);
    },
  );
});
