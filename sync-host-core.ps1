param(
    # A shimmer-host-core checkout. Relative paths are taken from this
    # repository's root, as sync-local-sdk.ps1 takes its SDK path.
    [string]$HostCorePath = "..\..\shimmer-host-core",
    # Build the core as WebAssembly and the TypeScript binding first. Required
    # unless -Local, so the build committed here is always the stamped commit's.
    [switch]$Build,
    # A trial of a branch or of uncommitted changes, never to be committed:
    # skips the checks that the build is from a clean commit on host-core's
    # main, and stamps it "published": false, which CI refuses.
    [switch]$Local
)

# DEV-1602, DEV-1647: copies shimmer-host-core's TypeScript binding and its core,
# built as WebAssembly, into vendor/host-core/, which the page runs on
# (DEFAULT_ENGINE in common/host-core/load.js; ?engine=sdk runs the web SDK
# instead). source.json beside it records the version, ABI and commit the page
# shows in its header. The library's LICENSE goes with it: its binary
# redistribution clause asks for the notice to travel with the build.
#
# vendor/host-core/ is committed, as vendor/'s web SDK build is, and GitHub
# Pages serves it from main. So a build meant for a commit is made here from a
# clean checkout of a commit on shimmer-host-core's main, never from a branch
# or a working tree: CI checks the stamp says so (verify.yml).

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

$commit = (git -C $hostCore rev-parse HEAD).Trim()
$dirty = [bool](git -C $hostCore status --porcelain --untracked-files=no)
# Whether the commit is on shimmer-host-core's main as GitHub has it, fetched
# by URL so the checkout's remote names don't matter (FETCH_HEAD only).
$published = $false
if (-not $dirty) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        git -C $hostCore fetch --quiet https://github.com/ShimmerResearch/shimmer-host-core.git main 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            git -C $hostCore merge-base --is-ancestor $commit FETCH_HEAD 2>&1 | Out-Null
            $published = ($LASTEXITCODE -eq 0)
        }
    } finally { $ErrorActionPreference = $saved }
}
if (-not $Local) {
    if ($dirty) { throw "shimmer-host-core has uncommitted changes. Sync a clean checkout of its main, or pass -Local for a trial you won't commit." }
    if (-not $published) { throw "shimmer-host-core $($commit.Substring(0, 7)) is not on its main branch on GitHub. Sync a checkout of main, or pass -Local for a trial you won't commit." }
    if (-not $Build) { throw "Pass -Build: the build committed here is built from the stamped commit, not taken from whatever dist/ holds." }
}

if ($Build) {
    Push-Location $hostCore
    try {
        Invoke-Native "cargo build" { cargo build --release --target wasm32-unknown-unknown }
    } finally { Pop-Location }
    Push-Location $binding
    try {
        if (-not (Test-Path "node_modules")) { Invoke-Native "npm ci" { npm ci --no-audit --no-fund } }
        # tsc never deletes: a module removed upstream would otherwise linger.
        if (Test-Path "dist") { Remove-Item -Recurse -Force "dist" }
        Invoke-Native "the binding's build" { npm run build }
    } finally { Pop-Location }
}

$dist = Join-Path $binding "dist"
$wasm = Join-Path $hostCore "target\wasm32-unknown-unknown\release\shimmer_host_core.wasm"
if (-not (Test-Path (Join-Path $dist "index.js"))) { throw "No binding build at $dist (run with -Build)" }
if (-not (Test-Path $wasm)) { throw "No WebAssembly build at $wasm (run with -Build)" }

$dest = Join-Path $repoRoot "vendor\host-core"
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
New-Item -ItemType Directory -Path $dest -Force | Out-Null
# The binding has a module per product family in subfolders (logandstream/,
# if820/ and so on), which the entry modules import: the whole tree goes, its
# JavaScript only (no type declarations or source maps, whose sources aren't
# shipped).
$distRoot = (Resolve-Path $dist).Path
Get-ChildItem $distRoot -Recurse -File -Filter "*.js" | ForEach-Object {
    $to = Join-Path $dest $_.FullName.Substring($distRoot.Length + 1)
    New-Item -ItemType Directory -Path (Split-Path -Parent $to) -Force | Out-Null
    Copy-Item $_.FullName $to
}
Copy-Item $wasm $dest
Copy-Item (Join-Path $hostCore "LICENSE") (Join-Path $dest "LICENSE")

# The crate's version and the ABI version the binding is written for, so the
# stamp says what it is to someone reading it (DEV-1647). The page reads both
# from the library itself when it loads, and uses these only for an older
# library that can't say.
$cargo = Get-Content (Join-Path $hostCore "Cargo.toml") -Raw
$version = if ($cargo -match '(?ms)^\[package\][^\[]*?^version\s*=\s*"([^"]+)"') { $Matches[1] } else { $null }
$coreTs = Get-Content (Join-Path $binding "src\core.ts") -Raw
$abi = if ($coreTs -match 'export const ABI_VERSION\s*=\s*(\d+)') { [int]$Matches[1] } else { $null }
$source = [ordered]@{
    version   = $version
    abi       = $abi
    commit    = $commit
    dirty     = $dirty
    published = $published
    branch    = (git -C $hostCore rev-parse --abbrev-ref HEAD).Trim()
    synced    = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$json = $source | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $dest "source.json"), $json, (New-Object System.Text.UTF8Encoding $false))

$files = (Get-ChildItem $dest -Recurse -File).Count
$kib = [math]::Round((Get-Item (Join-Path $dest "shimmer_host_core.wasm")).Length / 1KB)
$note = if ($dirty) { " (dirty, -Local)" } elseif (-not $published) { " (not on main, -Local)" } else { "" }
Write-Host "vendor/host-core: $files files from shimmer-host-core $version (ABI $abi) at $($commit.Substring(0, 7))$note, WebAssembly $kib KiB"
