# Thin PowerShell wrapper forwarding to the zero-dependency Node.js CLI (`scripts/ship.mjs`).
param(
    [string]$Message = "",
    [switch]$All,
    [switch]$Fast,
    [switch]$Supabase,
    [switch]$Cloudflare,
    [switch]$NoGit,
    [switch]$NoSupabase,
    [switch]$NoCloudflare,
    [switch]$CloudflareOnly,
    [switch]$SkipChecks,
    [switch]$NoVerify,
    [switch]$DryRun,
    [switch]$Auto,
    [switch]$PauseOnExit,
    [string[]]$Sql = @(),
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs = @()
)

$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ShipScript = Join-Path $ProjectRoot "scripts\ship.mjs"

$shipArgs = @()

if ($Message.Trim()) {
    $shipArgs += "--message"
    $shipArgs += $Message.Trim()
}
if ($Fast) { $shipArgs += "--fast" }
if ($NoGit -or $CloudflareOnly) { $shipArgs += "--no-git" }
if ($NoSupabase -or $CloudflareOnly) { $shipArgs += "--no-supabase" }
if ($NoCloudflare) { $shipArgs += "--no-cloudflare" }
if ($SkipChecks) { $shipArgs += "--skip-checks" }
if ($NoVerify) { $shipArgs += "--no-verify" }
if ($DryRun) { $shipArgs += "--dry-run" }
if ($PauseOnExit) { $shipArgs += "--pause" }
foreach ($sqlPath in $Sql) {
    if ($sqlPath.Trim()) {
        $shipArgs += "--sql"
        $shipArgs += $sqlPath.Trim()
    }
}
if ($ExtraArgs -and $ExtraArgs.Count -gt 0) {
    $shipArgs += $ExtraArgs
}

# Note: -All, -Auto, -Supabase, -Cloudflare are already enabled by default in scripts/ship.mjs.
& node $ShipScript @shipArgs
exit $LASTEXITCODE
