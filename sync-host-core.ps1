param(
    # A shimmer-host-core checkout. Relative paths are taken from this
    # repository's root, as sync-local-sdk.ps1 takes its SDK path.
    [string]$HostCorePath = "..\..\shimmer-host-core",
    # Build the core as WebAssembly and the TypeScript binding first.
    [switch]$Build
)

# DEV-1602: copies shimmer-host-core's TypeScript binding and its core, built as
# WebAssembly, into vendor/logandstream/, which the page runs on with
# ?engine=core (DEFAULT_ENGINE in common/host-core/load.js says which engine a
# page with no choice gets). source.json beside it records the version, ABI and
# commit the page shows in its header (DEV-1647).
#
# vendor/logandstream/ is git-ignored, and must stay so: shimmer-host-core is
# private, this repository is public, and GitHub Pages serves this repository's
# main. Its build must not enter this repository's history until the decision
# to publish the library is made.

$ErrorActionPreference = "Stop"

# Windows PowerShell 5.1 turns each line a native command writes to stderr into
# an error record, and under "Stop" the first one ends the script: -Build died
# at cargo's first "Compiling ..." line. Native commands are judged by their
# exit code instead.
function Invoke-Native([string]$What, [scriptblock]$Command) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { & $Command 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

$repoRoot = Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)
$hostCore = if ([IO.Path]::IsPathRooted($HostCorePath)) { $HostCorePath } else { Join-Path $repoRoot $HostCorePath }
if (-not (Test-Path (Join-Path $hostCore "Cargo.toml"))) {
    throw "Not a shimmer-host-core checkout: $hostCore (pass -HostCorePath)"
}
$hostCore = (Resolve-Path $hostCore).Path
$binding = Join-Path $hostCore "bindings\typescript"

if ($Build) {
    Push-Location $hostCore
    try {
        Invoke-Native "cargo build" { cargo build --release --target wasm32-unknown-unknown }
    } finally { Pop-Location }
    Push-Location $binding
    try {
        if (-not (Test-Path "node_modules")) { Invoke-Native "npm ci" { npm ci --no-audit --no-fund } }
        Invoke-Native "the binding's build" { npm run build }
    } finally { Pop-Location }
}

$dist = Join-Path $binding "dist"
$wasm = Join-Path $hostCore "target\wasm32-unknown-unknown\release\shimmer_logandstream.wasm"
if (-not (Test-Path (Join-Path $dist "index.js"))) { throw "No binding build at $dist (run with -Build)" }
if (-not (Test-Path $wasm)) { throw "No WebAssembly build at $wasm (run with -Build)" }

$dest = Join-Path $repoRoot "vendor\logandstream"
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Copy-Item (Join-Path $dist "*.js") $dest
Copy-Item $wasm $dest

$commit = (git -C $hostCore rev-parse HEAD).Trim()
$dirty = [bool](git -C $hostCore status --porcelain --untracked-files=no)
# The crate's version and the ABI version the binding is written for, so the
# stamp says what it is to someone reading it (DEV-1647). The page reads both
# from the library itself when it loads, and uses these only for an older
# library that can't say.
$cargo = Get-Content (Join-Path $hostCore "Cargo.toml") -Raw
$version = if ($cargo -match '(?ms)^\[package\][^\[]*?^version\s*=\s*"([^"]+)"') { $Matches[1] } else { $null }
$coreTs = Get-Content (Join-Path $binding "src\core.ts") -Raw
$abi = if ($coreTs -match 'export const ABI_VERSION\s*=\s*(\d+)') { [int]$Matches[1] } else { $null }
$source = [ordered]@{
    version = $version
    abi    = $abi
    commit = $commit
    dirty  = $dirty
    branch = (git -C $hostCore rev-parse --abbrev-ref HEAD).Trim()
    synced = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$json = $source | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $dest "source.json"), $json, (New-Object System.Text.UTF8Encoding $false))

$files = (Get-ChildItem $dest).Count
$kib = [math]::Round((Get-Item (Join-Path $dest "shimmer_logandstream.wasm")).Length / 1KB)
Write-Host "vendor/logandstream: $files files from shimmer-host-core $version (ABI $abi) at $($commit.Substring(0, 7))$(if ($dirty) { ' (dirty)' }), WebAssembly $kib KiB"
