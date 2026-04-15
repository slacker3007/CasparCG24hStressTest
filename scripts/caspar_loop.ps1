param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot "..\config\commands.json"),
    [string]$CasparHost = "127.0.0.1",
    [int]$CasparPort = 5250,
    [int]$ReconnectDelayMs = 2000,
    [int]$ResponseTimeoutMs = 1200,
    [string]$LogPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Log {
    param(
        [Parameter(Mandatory = $true)][string]$Message
    )

    $line = "[{0}] {1}" -f (Get-Date).ToString("s"), $Message
    Write-Host $line
    if ($LogPath) {
        Add-Content -Path $LogPath -Value $line
    }
}

function Read-Config {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        throw "Config file not found: $Path"
    }

    $json = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json

    if (-not $json.playCommands -or $json.playCommands.Count -ne 10) {
        throw "playCommands must contain exactly 10 items."
    }
    if (-not $json.blackPlayCommands -or $json.blackPlayCommands.Count -ne 10) {
        throw "blackPlayCommands must contain exactly 10 items."
    }

    foreach ($item in $json.playCommands) {
        if ($null -eq $item.channel -or $null -eq $item.layer -or [string]::IsNullOrWhiteSpace($item.clip)) {
            throw "Each playCommands entry must contain channel, layer, and clip."
        }
    }
    foreach ($item in $json.blackPlayCommands) {
        if ($null -eq $item.channel -or $null -eq $item.layer) {
            throw "Each blackPlayCommands entry must contain channel and layer."
        }
    }

    $result = [PSCustomObject]@{
        intervalMs                = if ($json.intervalMs) { [int]$json.intervalMs } else { 60000 }
        interCommandDelayMs       = if ($json.interCommandDelayMs) { [int]$json.interCommandDelayMs } else { 50 }
        blackPlayDelayMs          = if ($json.blackPlayDelayMs) { [int]$json.blackPlayDelayMs } else { 50000 }
        blackPlayTransitionFrames = if ($json.blackPlayTransitionFrames) { [int]$json.blackPlayTransitionFrames } else { 15 }
        playCommands              = @($json.playCommands)
        blackPlayCommands         = @($json.blackPlayCommands)
    }

    if ($result.blackPlayDelayMs -ge $result.intervalMs) {
        throw "blackPlayDelayMs must be smaller than intervalMs."
    }

    return $result
}

function Build-PlayCommands {
    param([Parameter(Mandatory = $true)]$Config)

    $list = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Config.playCommands) {
        $list.Add(("PLAY {0}-{1} {2}" -f $item.channel, $item.layer, $item.clip))
    }
    return $list
}

function Build-BlackCommands {
    param([Parameter(Mandatory = $true)]$Config)

    $list = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Config.blackPlayCommands) {
        $list.Add(("PLAY {0}-{1} #000000 MIX {2}" -f $item.channel, $item.layer, $Config.blackPlayTransitionFrames))
    }
    return $list
}

function Connect-Amcp {
    param(
        [Parameter(Mandatory = $true)][string]$CasparHostName,
        [Parameter(Mandatory = $true)][int]$Port
    )

    $client = New-Object System.Net.Sockets.TcpClient
    $client.NoDelay = $true
    $client.Connect($CasparHostName, $Port)

    $stream = $client.GetStream()
    $stream.ReadTimeout = $ResponseTimeoutMs
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    $writer = New-Object System.IO.StreamWriter($stream, [System.Text.Encoding]::UTF8)
    $writer.NewLine = "`r`n"
    $writer.AutoFlush = $true

    Write-Log ("Connected to AMCP at {0}:{1}" -f $CasparHostName, $Port)

    return [PSCustomObject]@{
        Client = $client
        Stream = $stream
        Reader = $reader
        Writer = $writer
    }
}

function Close-Amcp {
    param($Connection)
    if (-not $Connection) { return }

    try { $Connection.Reader.Close() } catch {}
    try { $Connection.Writer.Close() } catch {}
    try { $Connection.Stream.Close() } catch {}
    try { $Connection.Client.Close() } catch {}
}

function Send-AmcpCommand {
    param(
        [Parameter(Mandatory = $true)]$Connection,
        [Parameter(Mandatory = $true)][string]$Command
    )

    $Connection.Writer.WriteLine($Command)
    Write-Log ("AMCP => {0}" -f $Command)

    try {
        $response = $Connection.Reader.ReadLine()
        if ($null -ne $response) {
            Write-Log ("AMCP <= {0}" -f $response)
        } else {
            Write-Log "AMCP <= [no response line]"
        }
    } catch {
        Write-Log ("AMCP <= [read timeout/no immediate line] {0}" -f $_.Exception.Message)
    }
}

function Send-CommandList {
    param(
        [Parameter(Mandatory = $true)]$Connection,
        [Parameter(Mandatory = $true)]$Commands,
        [Parameter(Mandatory = $true)][int]$InterCommandDelayMs
    )

    foreach ($command in $Commands) {
        Send-AmcpCommand -Connection $Connection -Command $command
        if ($InterCommandDelayMs -gt 0) {
            Start-Sleep -Milliseconds $InterCommandDelayMs
        }
    }
}

function Wait-Until {
    param([Parameter(Mandatory = $true)][DateTime]$UtcTarget)

    $remainingMs = [int][Math]::Max(0, ($UtcTarget - [DateTime]::UtcNow).TotalMilliseconds)
    if ($remainingMs -gt 0) {
        Start-Sleep -Milliseconds $remainingMs
    }
}

$resolvedConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
$config = Read-Config -Path $resolvedConfigPath
$playCommands = Build-PlayCommands -Config $config
$blackCommands = Build-BlackCommands -Config $config

Write-Log ("Loaded config: {0} PLAY + {1} BLACK; interval={2}ms blackDelay={3}ms mix={4}" -f `
    $playCommands.Count, `
    $blackCommands.Count, `
    $config.intervalMs, `
    $config.blackPlayDelayMs, `
    $config.blackPlayTransitionFrames)

$connection = $null

try {
    while ($true) {
        while (-not $connection) {
            try {
                $connection = Connect-Amcp -CasparHostName $CasparHost -Port $CasparPort
            } catch {
                Write-Log ("Connect failed: {0}. Retrying in {1}ms." -f $_.Exception.Message, $ReconnectDelayMs)
                Start-Sleep -Milliseconds $ReconnectDelayMs
            }
        }

        $cycleStartUtc = [DateTime]::UtcNow
        $blackPhaseUtc = $cycleStartUtc.AddMilliseconds($config.blackPlayDelayMs)
        $nextCycleUtc = $cycleStartUtc.AddMilliseconds($config.intervalMs)

        Write-Log "Cycle start"
        try {
            Send-CommandList -Connection $connection -Commands $playCommands -InterCommandDelayMs $config.interCommandDelayMs
            Wait-Until -UtcTarget $blackPhaseUtc
            Send-CommandList -Connection $connection -Commands $blackCommands -InterCommandDelayMs $config.interCommandDelayMs
            Write-Log "Cycle completed"
        } catch {
            Write-Log ("Cycle error: {0}" -f $_.Exception.Message)
            Close-Amcp -Connection $connection
            $connection = $null
            Start-Sleep -Milliseconds $ReconnectDelayMs
            continue
        }

        Wait-Until -UtcTarget $nextCycleUtc
    }
} finally {
    Close-Amcp -Connection $connection
    Write-Log "Loop stopped"
}

