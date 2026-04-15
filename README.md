# CasparCG 20-Command Loop

This project runs a fixed command burst every 60 seconds from an HTML controller:

- 10 AMCP `PLAY` commands
- 10 AMCP black `PLAY` commands (`#000000 MIX 15`) sent 50s after loop start

The HTML page connects to a local WebSocket bridge, and the bridge forwards commands to CasparCG AMCP (`127.0.0.1:5250`).

## Project layout

- `bridge/server.js`: WebSocket -> AMCP TCP bridge
- `bridge/package.json`: bridge dependencies (`ws`)
- `template/controller.html`: controller UI loaded by CasparCG HTML producer
- `template/controller.js`: timed 20-command loop logic
- `config/commands.json`: fixed 10 `PLAY` + 10 black `PLAY` command map

## Prerequisites

- CasparCG Server running (AMCP enabled on port `5250`)
- Node.js 18+ installed

## Setup

1. Install bridge dependencies:

   ```powershell
   cd bridge
   npm install
   ```

2. Start the bridge:

   ```powershell
   npm start
   ```

3. Load `template/controller.html` in CasparCG HTML producer/template flow.

## Commands configuration

Edit `config/commands.json`:

- `intervalMs`: loop interval, default `60000`
- `interCommandDelayMs`: delay between each command in the 20-command burst
- `blackPlayDelayMs`: delay from cycle start before black commands, default `50000`
- `blackPlayTransitionFrames`: `MIX` duration for black transition, default `15`
- `playCommands`: exactly 10 entries with `channel`, `layer`, `clip`
- `blackPlayCommands`: exactly 10 entries with `channel`, `layer`

Example AMCP generated from current config:

- `PLAY 1-10 CLIP_01`
- ...
- `PLAY 1-19 CLIP_10`
- `PLAY 1-10 #000000 MIX 15`
- ...
- `PLAY 1-19 #000000 MIX 15`

## Runtime behavior

- Starts loop using UI **Start Loop** button or CasparCG `play()` callback.
- Sends 10 content `PLAY` commands at cycle start, then 10 black `PLAY` commands at +50s.
- Prevents overlapping cycles (`Skipped cycle` log if prior cycle still running).
- Reconnects to bridge/AMCP if connection drops.

## Suggested CasparCG test checklist

1. Confirm bridge log: `WebSocket bridge listening`
2. Confirm bridge log: `AMCP connected`
3. Confirm HTML status panel shows both Bridge and AMCP as connected
4. Start loop and verify each 60-second cycle sends 20 commands
5. Verify command count per cycle: 10 content `PLAY`, 10 black `PLAY #000000 MIX 15`
6. Run at least 10 minutes and check for stable reconnect behavior

