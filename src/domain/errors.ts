import type { UrlRejection } from "./url-policy.js";

export class InvalidUrlError extends Error {
  constructor(readonly reason: UrlRejection) {
    super(`invalid url: ${reason}`);
    this.name = "InvalidUrlError";
  }
}

/** Every attempt hit a code in use. With 62^8 codes this means the store is near full or broken. */
export class CodeSpaceExhaustedError extends Error {
  constructor() {
    super("could not find a free short code");
    this.name = "CodeSpaceExhaustedError";
  }
}
