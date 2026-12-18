#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDataFestMcpServer } from "./server";

export interface ParsedCliArgs {
  url?: string;
  token?: string;
  websiteId?: string;
  help: boolean;
}

export function parseMcpCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCliArgs {
  const out: ParsedCliArgs = {
    url: env.DATAFEST_API_URL ?? env.DATAFEST_API_BASE ?? env.DATAFEST_URL,
    token: env.DATAFEST_TOKEN ?? env.DATAFEST_SITE_KEY,
    websiteId: env.DATAFEST_WEBSITE_ID,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    if (arg === "--url" || arg === "-u") {
      const next = argv[++i];
      if (next) out.url = next;
      continue;
    }
    if (arg.startsWith("--url=")) {
      out.url = arg.slice("--url=".length);
      continue;
    }
    if (arg === "--token" || arg === "-t") {
      const next = argv[++i];
      if (next) out.token = next;
      continue;
    }
    if (arg.startsWith("--token=")) {
      out.token = arg.slice("--token=".length);
      continue;
    }
    if (arg === "--website-id" || arg === "-w") {
      const next = argv[++i];
      if (next) out.websiteId = next;
      continue;
    }
    if (arg.startsWith("--website-id=")) {
      out.websiteId = arg.slice("--website-id=".length);
      continue;
    }
  }

  return out;
}

export function printCliHelp(): void {
  const lines = [
    "datafest-mcp — DataFest Analytics MCP stdio server",
    "",
    "Usage:",
    "  datafest-mcp [--url <baseUrl>] [--token <bearerToken>] [--website-id <websiteId>]",
    "",
    "Options:",
    "  --url, -u <url>             DataFest API base URL (env: DATAFEST_API_URL, DATAFEST_API_BASE)",
    "  --token, -t <token>         DataFest Bearer / API / OAuth token (env: DATAFEST_TOKEN, DATAFEST_SITE_KEY)",
    "  --website-id, -w <id>       Default websiteId when omitted on tool calls (env: DATAFEST_WEBSITE_ID)",
    "  --help, -h                  Show help",
  ];
  process.stderr.write(`${lines.join("\n")}\n`);
}

export async function runMcpStdioCli(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const parsed = parseMcpCliArgs(argv, env);
  if (parsed.help) {
    printCliHelp();
    return;
  }

  if (!parsed.url) {
    throw new Error(
      "Missing DataFest API URL. Pass --url <https://your-datafest-host> or set DATAFEST_API_URL.",
    );
  }
  if (!parsed.token) {
    throw new Error(
      "Missing DataFest token. Pass --token <dfst_t_...|dfst_o_...|dfst_k_...> or set DATAFEST_TOKEN.",
    );
  }

  const server = createDataFestMcpServer({
    baseUrl: parsed.url,
    token: parsed.token,
    defaultWebsiteId: parsed.websiteId,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (import.meta.main) {
  runMcpStdioCli().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`datafest-mcp error: ${msg}\n`);
    process.exit(1);
  });
}
