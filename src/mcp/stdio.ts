#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createPublicServer } from "./publicServer.js";

const server = createPublicServer();
const transport = new StdioServerTransport();

await server.connect(transport);
