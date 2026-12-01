param(
    # A shimmer-host-core checkout. Relative paths are taken from this
    # repository's root, as sync-local-sdk.ps1 takes its SDK path.
    [string]$HostCorePath = "..\..\shimmer-host-core",
    # Build the core as WebAssembly and the TypeScript binding first.
    [switch]$Build
)

# DEV-1602: copies shimmer-host-core's TypeScript binding and its core, built as
# WebAssembly, into vendor/logandstream/, which the page loads with
# ?engine=core.
#
# vendor/logandstream/ is git-ignored, and must stay so: shimmer-host-core is
# private, this repository is public, and GitHub Pages serves this repository's
# main. Its build must not enter this repository's history until the decision
# to publish the library is made.

$ErrorActionPreference = "Stop"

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
        cargo build --release --target wasm32-unknown-unknown
        if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    } finally { Pop-Location }
    Push-Location $binding
    try {
        if (-not (Test-Path "node_modules")) { npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } }
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "the binding's build failed" }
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
$source = [ordered]@{
    commit = $commit
    dirty  = $dirty
    branch = (git -C $hostCore rev-parse --abbrev-ref HEAD).Trim()
    synced = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$json = $source | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $dest "source.json"), $json, (New-Object System.Text.UTF8Encoding $false))

$files = (Get-ChildItem $dest).Count
$kib = [math]::Round((Get-Item (Join-Path $dest "shimmer_logandstream.wasm")).Length / 1KB)
Write-Host "vendor/logandstream: $files files from shimmer-host-core $($commit.Substring(0, 7))$(if ($dirty) { ' (dirty)' }), WebAssembly $kib KiB"
