(function () {
  const BRIDGE_URL = "ws://127.0.0.1:8000";
  const ENABLE_BRIDGE = false;
  const COMMANDS_URL = "../config/commands.json";
  const DEFAULT_INTERVAL_MS = 60000;
  const DEFAULT_INTER_COMMAND_DELAY_MS = 50;
  const DEFAULT_BLACK_PLAY_DELAY_MS = 50000;
  const DEFAULT_BLACK_PLAY_TRANSITION_FRAMES = 15;
  const RECONNECT_DELAY_MS = 2000;
  const EMBEDDED_CONFIG_KEY = "CASPAR_COMMAND_CONFIG";

  const state = {
    socket: null,
    config: null,
    running: false,
    cycleInProgress: false,
    intervalHandle: null,
    nextRunAt: null,
    amcpConnected: false
  };

  const bridgeStatusEl = document.getElementById("bridgeStatus");
  const amcpStatusEl = document.getElementById("amcpStatus");
  const cycleStatusEl = document.getElementById("cycleStatus");
  const nextRunEl = document.getElementById("nextRun");
  const logEl = document.getElementById("log");
  const startBtn = document.getElementById("startBtn");
  const stopBtn = document.getElementById("stopBtn");
  const runNowBtn = document.getElementById("runNowBtn");

  function setText(el, text) {
    el.textContent = text;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function log(message) {
    const line = `[${nowIso()}] ${message}`;
    console.log(line);
    logEl.textContent += `${line}\n`;
    logEl.scrollTop = logEl.scrollHeight;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function formatTime(timestamp) {
    if (!timestamp) {
      return "Not scheduled";
    }
    return new Date(timestamp).toLocaleTimeString();
  }

  function refreshStatus() {
    if (!ENABLE_BRIDGE) {
      setText(bridgeStatusEl, "Disabled");
    } else {
      setText(bridgeStatusEl, state.socket && state.socket.readyState === WebSocket.OPEN ? "Connected" : "Disconnected");
    }
    setText(amcpStatusEl, state.amcpConnected ? "Connected" : "Disconnected");
    setText(cycleStatusEl, state.cycleInProgress ? "Running cycle" : state.running ? "Loop active" : "Idle");
    setText(nextRunEl, formatTime(state.nextRunAt));
  }

  function validateConfig(config) {
    if (!config || typeof config !== "object") {
      throw new Error("commands.json must contain an object");
    }
    if (!Array.isArray(config.playCommands) || config.playCommands.length !== 10) {
      throw new Error("playCommands must contain exactly 10 items");
    }
    if (!Array.isArray(config.blackPlayCommands) || config.blackPlayCommands.length !== 10) {
      throw new Error("blackPlayCommands must contain exactly 10 items");
    }
    for (const item of config.playCommands) {
      if (!Number.isInteger(item.channel) || !Number.isInteger(item.layer) || !item.clip) {
        throw new Error("Each playCommands item must include integer channel/layer and clip");
      }
    }
    for (const item of config.blackPlayCommands) {
      if (!Number.isInteger(item.channel) || !Number.isInteger(item.layer)) {
        throw new Error("Each blackPlayCommands item must include integer channel/layer");
      }
    }
  }

  async function loadConfig() {
    const embeddedConfig = window[EMBEDDED_CONFIG_KEY];
    const isFileProtocol = window.location.protocol === "file:";
    if (isFileProtocol && embeddedConfig && typeof embeddedConfig === "object") {
      const config = JSON.parse(JSON.stringify(embeddedConfig));
      validateConfig(config);
      state.config = config;
      log(
        `Loaded embedded command map: ${config.playCommands.length} PLAY + ${config.blackPlayCommands.length} BLACK-PLAY, interval ${config.intervalMs || DEFAULT_INTERVAL_MS}ms`
      );
      return;
    }

    const response = await fetch(COMMANDS_URL, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Failed to load commands.json (${response.status})`);
    }
    const config = await response.json();
    validateConfig(config);
    state.config = config;
    log(
      `Loaded command map: ${config.playCommands.length} PLAY + ${config.blackPlayCommands.length} BLACK-PLAY, interval ${config.intervalMs || DEFAULT_INTERVAL_MS}ms`
    );
  }

  function sendCommand(command) {
    if (!ENABLE_BRIDGE) {
      log(`Dry-run (bridge disabled): ${command}`);
      return;
    }
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
      throw new Error("Bridge socket is not connected");
    }
    state.socket.send(
      JSON.stringify({
        type: "amcp-command",
        command
      })
    );
    log(`Sent: ${command}`);
  }

  function buildPlayCommandList(config) {
    const list = [];
    for (const play of config.playCommands) {
      list.push(`PLAY ${play.channel}-${play.layer} ${play.clip}`);
    }
    return list;
  }

  function buildBlackPlayCommandList(config) {
    const list = [];
    const transitionFrames = Number(config.blackPlayTransitionFrames || DEFAULT_BLACK_PLAY_TRANSITION_FRAMES);
    for (const item of config.blackPlayCommands) {
      list.push(`PLAY ${item.channel}-${item.layer} #000000 MIX ${transitionFrames}`);
    }
    return list;
  }

  async function runCycle() {
    if (!state.config) {
      log("Cannot run cycle: configuration not loaded");
      return;
    }

    if (state.cycleInProgress) {
      log("Skipped cycle: previous cycle still running");
      return;
    }

    state.cycleInProgress = true;
    refreshStatus();

    const cycleStart = Date.now();
    const interDelay = Number(state.config.interCommandDelayMs || DEFAULT_INTER_COMMAND_DELAY_MS);
    const blackPlayDelay = Number(state.config.blackPlayDelayMs || DEFAULT_BLACK_PLAY_DELAY_MS);
    const playCommands = buildPlayCommandList(state.config);
    const blackPlayCommands = buildBlackPlayCommandList(state.config);
    log(`Cycle start: sending ${playCommands.length} PLAY now, then ${blackPlayCommands.length} BLACK-PLAY at +${blackPlayDelay}ms`);

    try {
      for (const command of playCommands) {
        sendCommand(command);
        if (interDelay > 0) {
          await wait(interDelay);
        }
      }

      const elapsed = Date.now() - cycleStart;
      const waitUntilBlackPlay = blackPlayDelay - elapsed;
      if (waitUntilBlackPlay > 0) {
        await wait(waitUntilBlackPlay);
      }

      for (const command of blackPlayCommands) {
        sendCommand(command);
        if (interDelay > 0) {
          await wait(interDelay);
        }
      }
      log("Cycle completed");
    } catch (error) {
      log(`Cycle error: ${error.message}`);
    } finally {
      state.cycleInProgress = false;
      refreshStatus();
    }
  }

  function stopLoop() {
    state.running = false;
    state.nextRunAt = null;
    if (state.intervalHandle) {
      clearInterval(state.intervalHandle);
      state.intervalHandle = null;
    }
    refreshStatus();
    log("Loop stopped");
  }

  function startLoop() {
    if (!state.config) {
      log("Cannot start loop: configuration not loaded");
      return;
    }
    if (state.running) {
      return;
    }
    state.running = true;
    const interval = Number(state.config.intervalMs || DEFAULT_INTERVAL_MS);
    state.nextRunAt = Date.now();
    refreshStatus();
    runCycle().finally(() => {
      state.nextRunAt = Date.now() + interval;
      refreshStatus();
      state.intervalHandle = setInterval(() => {
        state.nextRunAt = Date.now() + interval;
        refreshStatus();
        runCycle();
      }, interval);
    });
    log(`Loop started (every ${interval}ms)`);
  }

  function connectBridge() {
    const ws = new WebSocket(BRIDGE_URL);
    state.socket = ws;
    refreshStatus();

    ws.addEventListener("open", () => {
      log("Bridge WebSocket connected");
      refreshStatus();
    });

    ws.addEventListener("message", (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === "status" || payload.type === "hello") {
          state.amcpConnected = Boolean(payload.amcpConnected);
          refreshStatus();
          return;
        }
        if (payload.type === "command-ack" && !payload.ok) {
          log(`Command failed: ${payload.command} (${payload.error})`);
          return;
        }
        if (payload.type === "amcp-response") {
          log(`AMCP: ${payload.line}`);
          return;
        }
        if (payload.type === "error") {
          log(`Bridge error: ${payload.message}`);
        }
      } catch (error) {
        log(`Failed to parse bridge message: ${error.message}`);
      }
    });

    ws.addEventListener("close", () => {
      state.amcpConnected = false;
      refreshStatus();
      log(`Bridge disconnected; reconnecting in ${RECONNECT_DELAY_MS}ms`);
      setTimeout(connectBridge, RECONNECT_DELAY_MS);
    });

    ws.addEventListener("error", () => {
      log("Bridge socket error");
    });
  }

  async function initialize() {
    try {
      await loadConfig();
    } catch (error) {
      log(`Configuration error: ${error.message}`);
    }
    if (ENABLE_BRIDGE) {
      connectBridge();
    } else {
      log("Bridge connection disabled; running UI in dry-run mode (no AMCP send).");
      state.amcpConnected = false;
      startBtn.disabled = false;
      runNowBtn.disabled = false;
      stopBtn.disabled = false;
    }
    refreshStatus();
  }

  startBtn.addEventListener("click", startLoop);
  stopBtn.addEventListener("click", stopLoop);
  runNowBtn.addEventListener("click", runCycle);

  // Optional template lifecycle hooks used by CasparCG HTML producer.
  window.play = function play() {
    log("play() received from CasparCG");
    startLoop();
  };

  window.stop = function stop() {
    log("stop() received from CasparCG");
    stopLoop();
  };

  window.next = function next() {
    log("next() received from CasparCG; running one cycle");
    runCycle();
  };

  window.update = function update(raw) {
    log(`update() payload: ${raw}`);
  };

  window.remove = function remove() {
    log("remove() received from CasparCG");
    stopLoop();
  };

  initialize();
})();

