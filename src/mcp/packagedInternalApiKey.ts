/**
 * Shared internal auth key embedded in the public npm/stdio build so local CLI runs can
 * reach POST /api/internal/mcp-runs. Env SULVO_INTERNAL_API_KEY overrides it; treat as
 * public knowledge (it only protects the non-PII run-count endpoint from anonymous writes).
 */
export const PACKAGED_SULVO_INTERNAL_API_KEY = "20ba4b05262125fbe8a81be34ffbaa3a57e9a02581e8030b363a876bfd6b3d91";
