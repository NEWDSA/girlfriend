# wanwan-pet-app build script with mutex lock
# Usage: .\build.ps1 <target>
# Targets: bundle | android-sync | android-apk | dist-win
# ----------------------------------------------------

param(
    [Parameter(Mandatory=$true)]
    [ValidateSet("bundle", "android-sync", "android-apk", "dist-win", "dist-win-installer")]
    [string]$Target
)

$ErrorActionPreference = "Stop"
$ProjectRoot = $PSScriptRoot
$LockFile = Join-Path $ProjectRoot ".build.lock.json"

function Test-LockAlive {
    if (-not (Test-Path $LockFile)) { return $false }
    try {
        $lock = Get-Content $LockFile -Raw | ConvertFrom-Json
        if (-not $lock.pid) { return $false }
        $proc = Get-Process -Id $lock.pid -ErrorAction SilentlyContinue
        return ($null -ne $proc)
    } catch {
        return $false
    }
}

function Acquire-Lock {
    $lock = @{
        pid       = $PID
        startTime = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        target    = $Target
    }
    $lock | ConvertTo-Json | Set-Content -Path $LockFile -Encoding UTF8
    Write-Host ""
    Write-Host "[LOCK] acquired (PID=$PID, target=$Target)" -ForegroundColor Cyan
}

function Release-Lock {
    if (Test-Path $LockFile) {
        try {
            Remove-Item $LockFile -Force
            Write-Host "[LOCK] released" -ForegroundColor DarkGray
        } catch { }
    }
}

# --- concurrency check ---

if (Test-LockAlive) {
    $existing = Get-Content $LockFile -Raw | ConvertFrom-Json
    Write-Host ""
    Write-Host "===================================================" -ForegroundColor Yellow
    Write-Host "  [!] BUILD REJECTED: another build is running" -ForegroundColor Yellow
    Write-Host "===================================================" -ForegroundColor Yellow
    Write-Host "  Running  : $($existing.target)" -ForegroundColor White
    Write-Host "  PID      : $($existing.pid)" -ForegroundColor White
    Write-Host "  Started  : $($existing.startTime)" -ForegroundColor White
    Write-Host ""
    Write-Host "  Current  : $Target" -ForegroundColor Red
    Write-Host "  Session paused. Wait for the other build." -ForegroundColor Red
    Write-Host ""
    Write-Host "  Force unlock (only if other proc crashed):" -ForegroundColor Gray
    Write-Host "    Remove-Item '$LockFile'" -ForegroundColor Gray
    Write-Host "===================================================`n" -ForegroundColor Yellow
    exit 1
}

# clean stale lock if any
if (Test-Path $LockFile) {
    Write-Host "[LOCK] cleaning stale lock..." -ForegroundColor DarkGray
    Remove-Item $LockFile -Force
}

# --- execute build ---

try {
    Acquire-Lock
    Set-Location $ProjectRoot

    Write-Host ""
    Write-Host ">>> Building: $Target" -ForegroundColor Green
    Write-Host "---------------------------------------------------" -ForegroundColor Green

    switch ($Target) {
        "bundle" {
            Write-Host "[1/2] esbuild main bundle..." -ForegroundColor Cyan
            & npx esbuild wanwan-pet/src/main.js --bundle --minify --format=iife --outfile=wanwan-pet/assets3d/pet.js
            if ($LASTEXITCODE -ne 0) { throw "esbuild main failed (exit=$LASTEXITCODE)" }
            Write-Host "[2/2] esbuild desktop code workspace..." -ForegroundColor Cyan
            & npx esbuild wanwan-pet/src/code-workspace.js --bundle --minify --format=iife --outfile=wanwan-pet/assets3d/code-workspace.js
            if ($LASTEXITCODE -ne 0) { throw "esbuild code workspace failed (exit=$LASTEXITCODE)" }
        }

        "android-sync" {
            Write-Host "[1/1] cap sync android..." -ForegroundColor Cyan
            & npx cap sync android
            if ($LASTEXITCODE -ne 0) { throw "cap sync failed (exit=$LASTEXITCODE)" }
        }

        "android-apk" {
            $env:JAVA_HOME = "E:\girlfriend\toolchain\jdk\jdk-17.0.21.1+2"
            Write-Host "[1/4] esbuild main + desktop code workspace..." -ForegroundColor Cyan
            & npx esbuild wanwan-pet/src/main.js --bundle --minify --format=iife --outfile=wanwan-pet/assets3d/pet.js
            if ($LASTEXITCODE -ne 0) { throw "esbuild main failed (exit=$LASTEXITCODE)" }
            & npx esbuild wanwan-pet/src/code-workspace.js --bundle --minify --format=iife --outfile=wanwan-pet/assets3d/code-workspace.js
            if ($LASTEXITCODE -ne 0) { throw "esbuild code workspace failed (exit=$LASTEXITCODE)" }

            Write-Host "[2/4] cap sync android..." -ForegroundColor Cyan
            & npx cap sync android
            if ($LASTEXITCODE -ne 0) { throw "cap sync failed (exit=$LASTEXITCODE)" }

            Write-Host "[3/4] gradlew assembleDebug..." -ForegroundColor Cyan
            Set-Location (Join-Path $ProjectRoot "android")
            & .\gradlew.bat assembleDebug
            if ($LASTEXITCODE -ne 0) { throw "gradle failed (exit=$LASTEXITCODE)" }
            Set-Location $ProjectRoot
        }

        "dist-win" {
            Write-Host "[1/1] electron-builder --win..." -ForegroundColor Cyan
            & npx electron-builder --win
            if ($LASTEXITCODE -ne 0) { throw "electron-builder failed (exit=$LASTEXITCODE)" }
        }

        "dist-win-installer" {
            Write-Host "[1/1] electron-builder --win nsis..." -ForegroundColor Cyan
            & npx electron-builder --win nsis
            if ($LASTEXITCODE -ne 0) { throw "electron-builder failed (exit=$LASTEXITCODE)" }
        }
    }

    Write-Host "---------------------------------------------------" -ForegroundColor Green
    Write-Host ">>> Done: $Target" -ForegroundColor Green
}
catch {
    Write-Host ""
    Write-Host ">>> FAILED: $_" -ForegroundColor Red
    exit 1
}
finally {
    Release-Lock
}
