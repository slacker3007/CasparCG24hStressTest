const net = require("net");
const { WebSocketServer } = require("ws");

const WS_PORT = Number(process.env.WS_PORT || 8000);
const AMCP_HOST = process.env.AMCP_HOST || "127.0.0.1";
const AMCP_PORT = Number(process.env.AMCP_PORT || 5250);
const RECONNECT_DELAY_MS = Number(process.env.RECONNECT_DELAY_MS || 2000);

let amcpSocket = null;
let reconnectTimer = null;
let amcpConnected = false;
let amcpBuffer = "";

const wss = new WebSocketServer({ port: WS_PORT });
const clients = new Set();

function timestamp() {
  return new Date().toISOString();
}

function log(message) {
  console.log(`[${timestamp()}] ${message}`);
}

function broadcast(payload) {
  const encoded = JSON.stringify(payload);
  for (const client of clients) {
    if (client.readyState === client.OPEN) {
      client.send(encoded);
    }
  }
}

function setConnectionStatus(connected, reason) {
  amcpConnected = connected;
  broadcast({
    type: "status",
    amcpConnected,
    reason,
    at: timestamp()
  });
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectAmcp();
  }, RECONNECT_DELAY_MS);
}

function connectAmcp() {
  if (amcpSocket) {
    return;
  }

  log(`Connecting to CasparCG AMCP at ${AMCP_HOST}:${AMCP_PORT}`);
  const socket = new net.Socket();
  amcpSocket = socket;
  socket.setEncoding("utf8");

  socket.on("connect", () => {
    log("AMCP connected");
    setConnectionStatus(true, "connected");
  });

  socket.on("data", (chunk) => {
    amcpBuffer += chunk;
    const lines = amcpBuffer.split("\r\n");
    amcpBuffer = lines.pop() || "";

    for (const line of lines) {
      if (!line) {
        continue;
      }
      log(`AMCP <= ${line}`);
      broadcast({
        type: "amcp-response",
        line,
        at: timestamp()
      });
    }
  });

  socket.on("error", (error) => {
    log(`AMCP socket error: ${error.message}`);
    broadcast({
      type: "error",
      source: "amcp",
      message: error.message,
      at: timestamp()
    });
  });

  socket.on("close", () => {
    log("AMCP disconnected");
    amcpSocket = null;
    amcpBuffer = "";
    setConnectionStatus(false, "disconnected");
    scheduleReconnect();
  });

  socket.connect(AMCP_PORT, AMCP_HOST);
}

function sendAmcpCommand(command) {
  if (!amcpSocket || !amcpConnected) {
    return { ok: false, error: "AMCP is not connected" };
  }

  const clean = String(command || "").trim();
  if (!clean) {
    return { ok: false, error: "Command is empty" };
  }

  amcpSocket.write(`${clean}\r\n`);
  log(`AMCP => ${clean}`);
  return { ok: true };
}

wss.on("listening", () => {
  log(`WebSocket bridge listening on ws://127.0.0.1:${WS_PORT}`);
});

wss.on("connection", (ws) => {
  clients.add(ws);
  ws.send(
    JSON.stringify({
      type: "hello",
      amcpConnected,
      at: timestamp()
    })
  );

  ws.on("message", (rawMessage) => {
    let payload;

    try {
      payload = JSON.parse(rawMessage.toString());
    } catch (error) {
      ws.send(
        JSON.stringify({
          type: "error",
          source: "bridge",
          message: `Invalid JSON payload: ${error.message}`,
          at: timestamp()
        })
      );
      return;
    }

    if (payload.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", at: timestamp() }));
      return;
    }

    if (payload.type === "amcp-command") {
      const result = sendAmcpCommand(payload.command);
      ws.send(
        JSON.stringify({
          type: "command-ack",
          command: payload.command,
          ok: result.ok,
          error: result.error || null,
          at: timestamp()
        })
      );
      return;
    }

    ws.send(
      JSON.stringify({
        type: "error",
        source: "bridge",
        message: `Unsupported payload type: ${payload.type}`,
        at: timestamp()
      })
    );
  });

  ws.on("close", () => {
    clients.delete(ws);
  });

  ws.on("error", (error) => {
    log(`WebSocket client error: ${error.message}`);
  });
});

connectAmcp();

