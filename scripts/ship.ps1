# One step from "the code is ready" to a published release. Run it ONLY when you have decided to release.
#
#   pwsh scripts/ship.ps1 -Version 0.9.2 [-Migrations 0010_volumes.sql,0011_reports_profiles.sql] [-Notes "..."] [-DryRun]
#
# In this order, stopping at the first failure:
#   1. checks the tests pass (app: npm test, Worker party test is yours to run first)
#   2. raises the version in app/package.json and app/package-lock.json (lines 3 and 9)
#   3. applies the listed D1 migrations to the live database BY HAND (never "migrations apply"), then deploys the Worker
#   4. saves the upstream patches, builds the Android app, builds the installer (Apollo and Moonlight must be built already)
#   5. signs and publishes the release (scripts/release.ps1), with the installer and the APK
# It does not commit or push; do that yourself afterwards. -DryRun only prints the steps.
param([Parameter(Mandatory)][string]$Version, [string[]]$Migrations = @(), [string]$Notes = '', [switch]$DryRun)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Use three numbers, like 0.9.2: apps on 0.9.0 or older ignore four-part tags.' }
$root = Split-Path $PSScriptRoot -Parent

function Step($text, [scriptblock]$run) {
    Write-Host "==> $text" -ForegroundColor Cyan
    if ($DryRun) { return }
    & $run
    if ($LASTEXITCODE -ne 0) { throw "Failed: $text" }
}

Step 'App tests' { Push-Location "$root\app"; try { npm test } finally { Pop-Location } }

Step "Version $Version" {
    $pkg = "$root\app\package.json"
    $lock = "$root\app\package-lock.json"
    $json = [IO.File]::ReadAllText($pkg) -replace '("version":\s*")[^"]+(")', "`${1}$Version`${2}"
    [IO.File]::WriteAllText($pkg, $json, [Text.UTF8Encoding]::new($false))
    $lines = [IO.File]::ReadAllLines($lock)
    foreach ($i in 2, 8) { $lines[$i] = $lines[$i] -replace '("version":\s*")[^"]+(")', "`${1}$Version`${2}" }
    [IO.File]::WriteAllText($lock, ($lines -join "`r`n") + "`r`n", [Text.UTF8Encoding]::new($false))
    $global:LASTEXITCODE = 0
}

foreach ($m in $Migrations) {
    Step "Database migration $m (live)" { Push-Location "$root\cloud"; try { npx wrangler d1 execute moonshine --remote --file="migrations/$m" } finally { Pop-Location } }
}
if ($Migrations.Count -gt 0 -or (git -C $root diff --name-only HEAD -- cloud/src cloud/wrangler.toml)) {
    Step 'Deploy the Worker' { Push-Location "$root\cloud"; try { npx wrangler deploy } finally { Pop-Location } }
}

Step 'Save upstream patches' { pwsh "$PSScriptRoot\patches.ps1" save }
Step 'Android app (with its unit tests)' { pwsh "$PSScriptRoot\build-android.ps1" -Test }
Step 'Installer' { pwsh "$PSScriptRoot\package.ps1" }
Step "Publish v$Version" { pwsh "$PSScriptRoot\release.ps1" -Notes $Notes }
Write-Host "Done. Commit and push when you are ready (the tag v$Version was created by the release)." -ForegroundColor Green
