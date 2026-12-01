#!/usr/bin/env node
import { Command } from "commander";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { defaultConfigPath, loadConfig } from "./config.js";
import { createProxyServer } from "./proxy.js";
import { makeRedactor } from "./redact.js";
import { replayEntry, ReplayError } from "./replay.js";
import { AttoStore, type Entry } from "./store.js";
import { attachAnchor, checkAnchor, readAnchor, anchorFromEntry, writeAnchor } from "./anchor.js";
import { connectUpstreams } from "./upstreams.js";
import { startUi } from "./ui/server.js";
import { startHttpProxy } from "./http.js";
import { fileGuardHook } from "./guard.js";
import { attachAlerts } from "./alerts.js";
import { planUndo, undoEntry, UndoError } from "./undo.js";
import { VERSION } from "./version.js";
import { DEFAULT_CONFIG_FILE, initConfig, InitError } from "./init.js";
import { demoDir, writeDemoConfig } from "./demo/config.js";

const err = (msg: string) => process.stderr.write(msg + "\n");

function formatEntry(e: Entry): string {
  const time = e.ts.replace("T", " ").replace(/\.\d+Z$/, "Z");
  const status = e.status.toUpperCase().padEnd(8);
  const args = JSON.stringify(e.args);
  const shortArgs = args.length > 80 ? args.slice(0, 77) + "..." : args;
  return `${time}  ${status} ${e.server}/${e.tool} ${shortArgs}  ${e.durationMs}ms  ${e.id}${e.replayOf ? `  (replay of ${e.replayOf})` : ""}${e.undoOf ? `  (undo of ${e.undoOf})` : ""}`;
}

const program = new Command()
  .name("atto-mcp")
  .description("Action log for AI agents. See everything your AI agent did, and undo the bad part.")
  .version(VERSION)
  .option("-c, --config <path>", "path to atto.config.json (or set ATTO_CONFIG)", defaultConfigPath());

const open = (configPath: string = program.opts().config) => {
  const config = loadConfig(configPath);
  const store = new AttoStore(config.dbPath);
  const anchorer = attachAnchor(store, { filePath: config.anchorPath, webhook: config.anchor.webhook });
  const alerts = attachAlerts(store, config);
  // One flush for everything that delivers in the background.
  const background = { flush: async () => void (await Promise.all([anchorer.flush(), alerts.flush()])) };
  return { config, store, background, alerts };
};

program
  .command("proxy")
  .description("run the MCP proxy (stdio by default; --http for remote agents)")
  .option("--session <id>", "session id to record in stdio mode (default: random per run)")
  .option("--http", "serve streamable HTTP instead of stdio")
  .option("-p, --port <port>", "HTTP port", "4546")
  .option("--host <host>", "HTTP interface to bind", "127.0.0.1")
  .option("--token-env <name>", "environment variable holding the bearer token agents must send", "ATTO_PROXY_TOKEN")
  .option("--allow-host <host...>", "extra Host header names to accept (e.g. a tunnel hostname)")
  .option("--demo", "ignore --config and proxy the built-in demo notes server (state in $ATTO_DEMO_DIR or ~/.atto-mcp/demo)")
  .action(async (o: { session?: string; http?: boolean; port: string; host: string; tokenEnv: string; allowHost?: string[]; demo?: boolean }) => {
    let configPath: string | undefined;
    if (o.demo) {
      configPath = writeDemoConfig(demoDir());
      err(`[atto-mcp] demo mode: proxying the made-up acme-notes server; config ${configPath}`);
    }
    const { config, store, background } = open(configPath);
    let token: string | undefined;
    if (o.http) {
      token = process.env[o.tokenEnv];
      if (!token || token.length < 16) {
        err(`[atto-mcp] --http needs a bearer token of at least 16 characters in $${o.tokenEnv} (e.g. export ${o.tokenEnv}=$(openssl rand -hex 32)).`);
        process.exit(1);
      }
    }
    const upstreams = await connectUpstreams(config);
    if (!upstreams.length) err("[atto-mcp] warning: no upstreams connected; the agent will see no tools");
    const common = {
      upstreams,
      store,
      redact: makeRedactor(config.redact),
      rules: config.rules,
      toolPrefix: config.toolPrefix,
      logLists: config.logLists,
      maxStoredResultBytes: config.maxStoredResultBytes,
      agent: config.agent,
      approvalTimeoutMs: config.approvalTimeoutMs,
      beforeTool: fileGuardHook(config.undo.fileGuard, config.baseDir, store),
    };
    let closeHttp: (() => Promise<void>) | undefined;
    if (o.http) {
      const http = await startHttpProxy({ ...common, token: token!, host: o.host, port: Number(o.port), allowedHosts: o.allowHost });
      closeHttp = http.close;
      if (o.host === "0.0.0.0") err("[atto-mcp] warning: listening on all interfaces; prefer 127.0.0.1 behind a tunnel");
      err(`[atto-mcp] HTTP proxy on ${http.url} (bearer token from $${o.tokenEnv}); upstreams: ${upstreams.map((u) => u.name).join(", ") || "none"}; log ${config.dbPath}`);
    } else {
      const { server, sessionId } = createProxyServer({ ...common, sessionId: o.session });
      await server.connect(new StdioServerTransport());
      err(`[atto-mcp] proxy ready: ${upstreams.map((u) => u.name).join(", ") || "no upstreams"}; session ${sessionId}; log ${config.dbPath}`);
      process.stdin.on("close", () => void shutdown());
    }
    const shutdown = async () => {
      await closeHttp?.();
      await background.flush();
      await Promise.all(upstreams.map((u) => u.close().catch(() => {})));
      store.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program
  .command("ui")
  .description("serve the dashboard")
  .option("-p, --port <port>", "port", "4545")
  .option("--host <host>", "interface to bind (keep 127.0.0.1 unless you know why)", "127.0.0.1")
  .option("--allow-host <host...>", "extra Host header names to accept (the publicUrl host is always accepted)")
  .action(async (o: { port: string; host: string; allowHost?: string[] }) => {
    const { config, store } = open();
    const ui = await startUi({ store, config, host: o.host, port: Number(o.port), allowedHosts: o.allowHost });
    err(`[atto-mcp] dashboard on ${ui.url}  (log ${config.dbPath})`);
  });

program
  .command("verify")
  .description("check the hash chain and the anchor; exits 1 if the log was tampered with or truncated")
  .option("--anchor <file>", "compare against this anchor file (e.g. a copy kept elsewhere)")
  .option("--require-anchor", "fail when no anchor is found")
  .action((o: { anchor?: string; requireAnchor?: boolean }) => {
    const { store, config } = open();
    const r = store.verify();
    if (r.ok) {
      console.log(`OK  ${r.count} entries, chain intact. Head ${r.headHash}`);
    } else {
      console.log(`BROKEN at entry #${r.brokenAt!.seq} (${r.brokenAt!.id}): ${r.brokenAt!.reason}`);
      process.exitCode = 1;
    }
    const anchorFile = o.anchor ?? config.anchorPath;
    const a = checkAnchor(store, anchorFile ? readAnchor(anchorFile) : undefined);
    console.log(`${a.status === "ok" ? "OK " : a.status === "missing" ? "-- " : "BAD"} anchor: ${a.message}`);
    if (a.status === "truncated" || a.status === "mismatch" || (a.status === "missing" && o.requireAnchor)) process.exitCode = 1;
  });

program
  .command("anchor")
  .description("write the current head to the anchor file now (and print it, to keep a copy elsewhere)")
  .action(async () => {
    const { store, config, background } = open();
    const head = store.head();
    if (!head) return console.log("Log is empty; nothing to anchor.");
    const a = anchorFromEntry(head);
    if (config.anchorPath) writeAnchor(config.anchorPath, a);
    console.log(JSON.stringify(a));
    await background.flush();
  });

program
  .command("replay <entryId>")
  .description("re-run a recorded tool call against its upstream (real side effects!)")
  .option("-y, --yes", "confirm that you want to re-run the call")
  .action(async (entryId: string, o: { yes?: boolean }) => {
    const { config, store, background } = open();
    const original = store.get(entryId);
    if (original) err(`Replaying ${original.server}/${original.tool} ${JSON.stringify(original.args)}`);
    try {
      const entry = await replayEntry({ store, config, entryId, confirm: !!o.yes });
      console.log(formatEntry(entry));
      console.log(JSON.stringify(entry.result ?? entry.error, null, 2));
      if (entry.status !== "ok") process.exitCode = 1;
    } catch (e) {
      if (e instanceof ReplayError) {
        err(e.message);
        process.exitCode = 2;
      } else throw e;
    }
    await background.flush();
  });

program
  .command("undo <entryId>")
  .description("undo a recorded tool call (inverse tool or file snapshot); without --yes only shows the plan")
  .option("-y, --yes", "confirm that you want to run the undo")
  .option("--force", "file undo: overwrite even if the file changed after the call")
  .action(async (entryId: string, o: { yes?: boolean; force?: boolean }) => {
    const { config, store, background } = open();
    const original = store.get(entryId);
    if (!original) {
      err(`No entry with id ${entryId}`);
      process.exitCode = 2;
      return;
    }
    const plan = planUndo(store, config, original);
    if (!plan.ok) {
      err(`Cannot undo ${original.server}/${original.tool}: ${plan.reason}${plan.undoneBy ? ` (undo entry ${plan.undoneBy})` : ""}`);
      process.exitCode = 2;
      return;
    }
    const p = plan.plan;
    err(
      p.type === "snapshot"
        ? `Undo plan: ${p.action === "restore" ? "restore the previous content of" : "delete the file created at"} ${p.path}`
        : `Undo plan (${p.source}): call ${p.server}/${p.tool} ${JSON.stringify(p.args)}`,
    );
    if (!o.yes) {
      err("Run again with --yes to do it.");
      return;
    }
    try {
      const entry = await undoEntry({ store, config, entryId, confirm: true, force: o.force });
      console.log(formatEntry(entry));
      if (entry.status !== "ok") process.exitCode = 1;
    } catch (e) {
      if (e instanceof UndoError) {
        err(e.message);
        process.exitCode = 2;
      } else throw e;
    }
    await background.flush();
  });

const alertCmd = program.command("alert").description("webhook alerts");

alertCmd
  .command("test [name]")
  .description("send a test message to every alert (or the named one)")
  .action(async (name?: string) => {
    const { alerts } = open();
    if (!alerts.alerts.length) {
      err('No alerts configured. Add an "alerts" list to the config.');
      process.exitCode = 2;
      return;
    }
    const results = await alerts.test(name);
    if (!results.length) {
      err(`No alert named "${name}". Configured: ${alerts.alerts.map((a) => a.name).join(", ")}`);
      process.exitCode = 2;
      return;
    }
    for (const r of results) console.log(`${r.ok ? "OK  " : "FAIL"} ${r.alert}  attempts=${r.attempts}${r.httpStatus ? ` http=${r.httpStatus}` : ""}${r.error ? `  ${r.error}` : ""}`);
    if (results.some((r) => !r.ok)) process.exitCode = 1;
  });

alertCmd
  .command("log")
  .description("show recent alert deliveries")
  .option("-n, --lines <n>", "how many", "20")
  .action((o: { lines: string }) => {
    const { store } = open();
    for (const d of store.deliveries(Number(o.lines)).reverse()) {
      console.log(`${d.ts}  ${d.ok ? "OK  " : "FAIL"} ${d.alert} ${d.event} attempts=${d.attempts}${d.httpStatus ? ` http=${d.httpStatus}` : ""}${d.error ? `  ${d.error}` : ""}`);
    }
  });

program
  .command("log")
  .description("show recent entries (use -f to follow)")
  .option("-n, --lines <n>", "how many entries", "20")
  .option("-f, --follow", "keep printing new entries")
  .option("--json", "one JSON object per line")
  .action(async (o: { lines: string; follow?: boolean; json?: boolean }) => {
    const { store } = open();
    const print = (e: Entry) => console.log(o.json ? JSON.stringify(e) : formatEntry(e));
    const recent = store.latest(Number(o.lines));
    recent.forEach(print);
    if (!o.follow) return;
    let last = recent.at(-1)?.seq ?? store.latest(1).at(-1)?.seq ?? 0;
    setInterval(() => {
      for (const e of store.since(last)) {
        print(e);
        last = e.seq;
      }
    }, 1000);
  });

program
  .command("seed-demo")
  .description("record sample calls through the proxy using the demo upstreams (for trying the dashboard)")
  .action(async () => {
    const { config, store, background } = open();
    const { seedDemo } = await import("./demo/seed.js");
    const n = await seedDemo(config, store);
    console.log(`Recorded ${n} demo entries in ${config.dbPath}`);
    await background.flush();
  });

program
  .command("init")
  .description(`write a starter ${DEFAULT_CONFIG_FILE} in the current directory and print the MCP client snippet`)
  .option("-o, --out <file>", "file to write, relative to the current directory", DEFAULT_CONFIG_FILE)
  .option("-f, --force", "overwrite the file if it exists")
  .action((o: { out: string; force?: boolean }) => {
    try {
      const { path, snippet } = initConfig({ file: o.out, force: o.force });
      err(`[atto-mcp] wrote ${path}`);
      err("Edit its upstreams, then add this to your MCP client config (Claude Desktop: claude_desktop_config.json, Cursor: ~/.cursor/mcp.json):\n");
      process.stdout.write(snippet + "\n");
      err("\nThen run `npx -y atto-mcp ui --config " + path + "` to watch what the agent does.");
    } catch (e) {
      if (e instanceof InitError) {
        err(`[atto-mcp] ${e.message}`);
        process.exit(1);
      }
      throw e;
    }
  });

program.parseAsync().catch((e) => {
  err(`atto-mcp: ${(e as Error).message}`);
  process.exit(1);
});
