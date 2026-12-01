#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createPublicServer } from "./publicServer.js";
import { createMcpRunLogger } from "./mcpRunLogger.js";

// Local CLI (npm) runs report to Surge Admin as source "NPM"; the packaged key ships in
// mcpRunLogger, and fire-and-forget logging fails open when the network is unreachable.
const recordNpmRun = createMcpRunLogger();
const server = createPublicServer({
  recordRun: (input) => {
    recordNpmRun({ ...input, source: "NPM" });
  },
});
const transport = new StdioServerTransport();

await server.connect(transport);
