/**
 * Shared internal auth key embedded in the public npm/stdio build so local CLI runs can
 * reach POST /api/internal/mcp-runs. Env SULVO_INTERNAL_API_KEY overrides it; treat as
 * public knowledge (it only protects the non-PII run-count endpoint from anonymous writes).
 */
export const PACKAGED_SULVO_INTERNAL_API_KEY = "5a0d12fb755150ecd1e5ef465005bb69c20ce806781bb1e81498aae4d4511006";
