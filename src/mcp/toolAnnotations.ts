import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

// Every tool sets all three hints explicitly. The rules follow OpenAI's app-directory guidance:
// - readOnlyHint is true only when nothing outside the call changes.
// - destructiveHint is false only for read-only tools and purely additive writes. Deletes,
//   overwrites, cancellations, and irreversible sends (such as submitting a signup form) are true.
// - openWorldHint is true when the tool reaches arbitrary public websites or destinations, or
//   submits a form to an outside service. Tools confined to the caller's own Sulvo account or
//   workspace, or that return static text, are false.

/** Read-only public check of a caller-chosen website. */
export const READ_PUBLIC_WEB: ToolAnnotations = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
});

/** Static reference text, or a read of the caller's own Sulvo records. */
export const READ_BOUNDED: ToolAnnotations = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
});

/** Adds a record or records a check result in the caller's Sulvo account. Replaces nothing. */
export const WRITE_ADDITIVE: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
});

/** Deletes, overwrites, or makes an irreversible change in the caller's Sulvo account. */
export const WRITE_DESTRUCTIVE: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
});

/** Irreversibly sends data outside the caller's account: a signup form or an emailed report. */
export const SEND_OUTSIDE: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
});
