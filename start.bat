@echo off
setlocal
pushd "%~dp0" || exit /b 1

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
    echo AI Flow requires Node.js 24 or later. Install it from https://nodejs.org/
    goto :failed
)
where.exe /q npm.cmd
if errorlevel 1 (
    echo npm.cmd was not found. Please install npm with Node.js.
    goto :failed
)

node -e "const p = require('./package.json'); for (const name of Object.keys({...p.dependencies, ...p.devDependencies})) require.resolve(name)" >nul 2>&1
if errorlevel 1 (
    echo Installing AI Flow dependencies...
    call npm.cmd ci --include=dev
    if errorlevel 1 goto :failed
)

echo Starting AI Flow... Press Ctrl+C to stop.
call npm.cmd start -- --open %*
if errorlevel 1 goto :failed
popd
exit /b 0

:failed
popd
pause
exit /b 1
