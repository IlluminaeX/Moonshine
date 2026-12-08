# Builds the browser play helper (webplay/) with MSYS2 UCRT64 into build/web/moonshine-web.exe, one static exe.
# Downloads libdatachannel (pinned tag, with its submodules) into vendor/ the first time.
# Usage: pwsh scripts/build-web.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$msys = if ($env:MSYS2_ROOT) { $env:MSYS2_ROOT } else { 'C:\msys64' }
$bash = Join-Path $msys 'usr\bin\bash.exe'
if (-not (Test-Path $bash)) { throw "MSYS2 not found at $msys (set MSYS2_ROOT)" }

function Invoke-Ucrt([string]$cmd) {
    $env:MSYSTEM = 'UCRT64'
    $env:CHERE_INVOKING = '1'
    & $bash -lc $cmd
    if ($LASTEXITCODE -ne 0) { throw "MSYS2 command failed ($LASTEXITCODE): $cmd" }
}

$ldcTag = 'v0.24.9'
$ldc = Join-Path $root 'vendor\libdatachannel'
if (-not (Test-Path (Join-Path $ldc 'CMakeLists.txt'))) {
    git clone --depth 1 --branch $ldcTag --recurse-submodules --shallow-submodules https://github.com/paullouisageneau/libdatachannel.git $ldc
    if ($LASTEXITCODE -ne 0) { throw 'Could not download libdatachannel' }
}

# moonlight-common-c is ours (patched); make sure the patches are in place.
& (Join-Path $PSScriptRoot 'patches.ps1') apply

$src = (Join-Path $root 'webplay') -replace '\\', '/'
$build = (Join-Path $root 'build\web') -replace '\\', '/'
$ldcU = $ldc -replace '\\', '/'
Invoke-Ucrt "cmake -S '$src' -B '$build' -G Ninja -DCMAKE_BUILD_TYPE=Release -DLIBDATACHANNEL_DIR='$ldcU' && cmake --build '$build' --target moonshine-web -j `$(nproc) && strip '$build/moonshine-web.exe'"
Write-Host "Browser play helper built: $build/moonshine-web.exe"
