@echo off
chcp 65001 >nul
setlocal
title 今天吃什么 - 吃饭选择器
cd /d "%~dp0"

set "MEAL_NODE="
for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined MEAL_NODE set "MEAL_NODE=%%N"
if not defined MEAL_NODE if exist "D:\node\node.exe" set "MEAL_NODE=D:\node\node.exe"
if not defined MEAL_NODE (
  echo 没有找到 Node.js。请先安装 Node.js，再重新打开此文件。
  echo 安装后请确认在命令行输入 node --version 能显示版本。
  pause
  exit /b 1
)

"%MEAL_NODE%" -e "require('qrcode')" >nul 2>nul
if errorlevel 1 (
  echo 正在安装二维码依赖，首次安装需要联网……
  call :install_dependencies
  if errorlevel 1 (
    echo.
    echo 依赖安装失败。请检查网络连接，以及 Node.js 是否包含 npm。
    echo 也可以在项目目录手动运行 npm install，再重新打开此文件。
    pause
    exit /b 1
  )
)

echo.
echo 正在启动吃饭选择器，浏览器会自动打开电脑管理页面。
echo 手机与电脑连接同一个 Wi-Fi 后，扫描管理页面上的二维码。
echo 请保持此窗口打开；关闭窗口会停止服务。
echo.
"%MEAL_NODE%" server.cjs --open
set "MEAL_EXIT=%errorlevel%"
echo.
echo 服务已停止。若启动失败，请查看上方错误信息。
pause
exit /b %MEAL_EXIT%

:install_dependencies
set "MEAL_NPM="
for %%N in ("%MEAL_NODE%") do if exist "%%~dpNnpm.cmd" set "MEAL_NPM=%%~dpNnpm.cmd"
if not defined MEAL_NPM for /f "delims=" %%N in ('where npm.cmd 2^>nul') do if not defined MEAL_NPM set "MEAL_NPM=%%N"
if not defined MEAL_NPM exit /b 1
if exist "package-lock.json" (
  call "%MEAL_NPM%" ci --omit=dev
) else (
  call "%MEAL_NPM%" install --omit=dev
)
exit /b %errorlevel%
