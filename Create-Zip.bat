@echo off
cd /d "%~dp0"
set "OUT=%~dp0..\safesignal.zip"
echo Creating "%OUT%" ...
powershell -NoProfile -Command "Compress-Archive -Path '%~dp0*' -DestinationPath '%OUT%' -Force"
if %ERRORLEVEL% EQU 0 (
  echo Done! Created: %OUT%
  explorer /select,"%OUT%"
) else (
  echo Could not create zip automatically. Right-click the safesignal folder in Explorer and choose "Compress to -> ZIP file".
  pause
)
