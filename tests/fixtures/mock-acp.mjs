// Minimal ACP test fixture used by tests/test-v02-acp-manager.mjs.
// Speaks JSON-RPC 2.0 NDJSON on stdin/stdout and keeps sessions per process.

let nextSession = 0;
const sessions = new Set();
const cwdIdx = process.argv.indexOf("-C");
const workspace = cwdIdx >= 0 ? process.argv[cwdIdx + 1] : process.cwd();
const processes = [];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}
function later(fn, ms) {
  setTimeout(fn, ms);
}

let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function handle(msg) {
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: {
          name: "mock-acp",
          pid: process.pid,
          cwd: process.cwd(),
          workspace,
          jcodeHome: process.env.JCODE_HOME || null,
          githubToken: process.env.GITHUB_TOKEN || null,
          adminPassword: process.env.AETHER_ADMIN_PASSWORD || null,
          providerKey: process.env.DEEPSEEK_API_KEY || null,
          dbPassword: process.env.DATABASE_URL || null,
        },
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    const sessionId = `mock-${process.pid}-${++nextSession}`;
    sessions.add(sessionId);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId,
        configOptions: [{ id: "model", currentValue: "mock-model", options: [{ value: "mock-model", name: "Mock" }] }],
        models: [],
        pid: process.pid,
        jcodeHome: process.env.JCODE_HOME || null,
        sessionCwd: msg.params?.cwd || null,
      },
    });
    notify("session/update", {
      sessionId,
      update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "mock", description: "Mock" }] },
    });
    return;
  }
  if (msg.method === "session/load") {
    const sessionId = msg.params?.sessionId;
    if (!sessions.has(sessionId)) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Unknown ACP session id" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId,
        configOptions: [{ id: "model", currentValue: "mock-model", options: [{ value: "mock-model", name: "Mock" }] }],
        models: [],
        pid: process.pid,
        jcodeHome: process.env.JCODE_HOME || null,
      },
    });
    return;
  }
  if (msg.method === "session/fork") {
    const oldId = msg.params?.sessionId;
    if (!sessions.has(oldId)) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Unknown ACP session id" } });
      return;
    }
    const sessionId = `mock-${process.pid}-${++nextSession}`;
    sessions.add(sessionId);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId,
        configOptions: [{ id: "model", currentValue: "mock-model", options: [{ value: "mock-model", name: "Mock" }] }],
        models: [],
      },
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    const sessionId = msg.params?.sessionId;
    if (!sessions.has(sessionId)) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Unknown ACP session id" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        configOptions: [
          { id: "model", currentValue: msg.params?.value || "mock-model", options: [{ value: "mock-model", name: "Mock" }] },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/prompt") {
    const sessionId = msg.params?.sessionId;
    if (!sessions.has(sessionId)) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Unknown ACP session id" } });
      return;
    }
    const text = msg.params?.prompt?.map((p) => p.text || "").join(" ") || "";
    if (text.includes("__emit_unknown__")) {
      notify("session/update", { sessionId: "unregistered-session", update: { sessionUpdate: "agent_message_chunk", text: "leak" } });
    }
    notify("session/update", {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", text: `echo:${text}` },
    });
    if (text.includes("__slow__")) {
      later(() => {
        send({ jsonrpc: "2.0", id: msg.id, result: { usage: { inputTokens: 1, outputTokens: 1 }, pid: process.pid } });
      }, 1200);
      return;
    }
    later(() => {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { usage: { inputTokens: 2, outputTokens: 3 }, pid: process.pid, jcodeHome: process.env.JCODE_HOME || null },
      });
    }, 20);
    return;
  }
  if (msg.method === "session/close") {
    sessions.delete(msg.params?.sessionId);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/cancel") {
    // no response expected for notification
    return;
  }
  if (msg.id != null) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: " + msg.method } });
  }
}

process.on("exit", () => {
  processes.length = 0;
});
