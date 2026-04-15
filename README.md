# CasparCG 20-Command Loop (No Install)

This project can run the full command loop using only built-in Windows PowerShell and CasparCG AMCP:

- 10 content `PLAY` commands at cycle start
- 10 black `PLAY ... #000000 MIX 15` commands at +50 seconds
- repeats every 60 seconds

No Node.js/npm installation is required.

## Project layout

- `scripts/caspar_loop.ps1`: PowerShell AMCP loop runner (`TcpClient` + scheduler + reconnect)
- `config/commands.json`: fixed 10 content `PLAY` + 10 black `PLAY` command map and timing
- `config/commands.js`: browser-loadable copy of command map for `file://` controller mode
- `template/controller.html`: optional UI controller (not required for PowerShell loop mode)
- `template/controller.js`: optional UI controller logic (not required for PowerShell loop mode)

## Prerequisites

- CasparCG Server running
- AMCP enabled on `127.0.0.1:5250`
- Windows PowerShell available (built-in)

## Run (PowerShell)

1. From workspace root:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\caspar_loop.ps1
   ```

2. Stop loop with `Ctrl+C`.

Optional arguments:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\caspar_loop.ps1 `
  -ConfigPath .\config\commands.json `
  -CasparHost 127.0.0.1 `
  -CasparPort 5250 `
  -LogPath .\caspar_loop.log
```

## Commands configuration

Edit `config/commands.json`:

- `intervalMs`: loop interval, default `60000`
- `interCommandDelayMs`: delay between each command in the 20-command burst
- `blackPlayDelayMs`: delay from cycle start before black commands, default `50000`
- `blackPlayTransitionFrames`: `MIX` duration for black transition, default `15`
- `playCommands`: exactly 10 entries with `channel`, `layer`, `clip`
- `blackPlayCommands`: exactly 10 entries with `channel`, `layer`

If you run `template/controller.html` directly via `file://`, also keep `config/commands.js` in sync with `config/commands.json` (the browser blocks JSON `fetch` from local file origin).

Example AMCP generated from current config:

- `PLAY 1-10 Project1/Numbers/1`
- ...
- `PLAY 1-19 Project1/Numbers/10`
- `PLAY 1-10 #000000 MIX 15`
- ...
- `PLAY 1-19 #000000 MIX 15`

## Runtime behavior

- Sends 10 content `PLAY` commands immediately at each cycle start.
- Sends 10 black `PLAY #000000 MIX 15` commands at +`blackPlayDelayMs` (default `50000`).
- Uses drift-safe cycle timing to keep loop cadence aligned to `intervalMs`.
- Reconnects to AMCP automatically on connection failures.
- Logs sent commands and response lines to console (and optional log file).

## Telnet quick check (manual)

Use Telnet to verify AMCP is reachable:

```powershell
telnet 127.0.0.1 5250
```

Then manually test:

```text
PLAY 1-10 Project1/Numbers/1
PLAY 1-10 #000000 MIX 15
```

## Suggested CasparCG test checklist

1. Start CasparCG and confirm AMCP port `5250` is open.
2. Run `scripts/caspar_loop.ps1`.
3. Verify each 60-second cycle sends 20 commands total.
4. Verify command split: 10 content `PLAY` at start, 10 black `PLAY` at +50s.
5. Validate clips resolve to `Project1/Numbers/1..10`.
6. Run for at least 10 minutes and check timing stability and reconnect behavior.

