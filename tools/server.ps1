# Builds, tests or runs the C++ server with Visual Studio 2022. Usage: tools\server.ps1 build|test|run
param([ValidateSet('build', 'test', 'run')][string]$Task = 'build')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Install Visual Studio 2022 Build Tools with the C++ workload.' }

if ($Task -eq 'run') {
    Get-Content "$root\.env" | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { Set-Item "env:$($Matches[1])" $Matches[2].Trim() }
    $env:DATA_DIR = "$root\server\data"
    & "$root\server\build\motoresq_server.exe"
    exit $LASTEXITCODE
}
# Load the compiler environment into this session.
cmd /c "`"$vs\VC\Auxiliary\Build\vcvars64.bat`" >nul && set" | ForEach-Object { if ($_ -match '^([^=]+)=(.*)$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
$env:VCPKG_ROOT = "$vs\VC\vcpkg"
Push-Location "$root\server"
try {
    if ($Task -eq 'test') { ctest --preset windows; exit $LASTEXITCODE }
    cmake --preset windows
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    cmake --build --preset windows
    exit $LASTEXITCODE
} finally { Pop-Location }
