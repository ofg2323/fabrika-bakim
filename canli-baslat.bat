@echo off
setlocal
title Fabrika Bakim Yonetimi (CMMS) - Canli Yayin
cls

echo ================================================================
echo  Fabrika Bakim Yonetimi - Guvenli Canli Tunel Baslatici
echo ================================================================
echo.

:: 0. Zip icinden dogrudan calistirma kontrolu
echo "%~dp0" | findstr /i "\\AppData\\Local\\Temp" >nul
if %errorlevel% equ 0 goto err_temp_zip

:: 1. Node.js ve npm kontrolu
where node >nul 2>nul
if %errorlevel% neq 0 goto err_no_node
where npm >nul 2>nul
if %errorlevel% neq 0 goto err_no_node

:: 2. Klasor kontrolu
if not exist "%~dp0backend" goto err_no_backend
cd /d "%~dp0backend"

:: 3. .env dosyasi kontrolu
if not exist ".env" goto err_no_env

:: 4. node_modules kontrolu
if exist "node_modules" goto check_cloudflared
echo [BILGI] Ilk kurulum tespit edildi, bagimliliklar yukleniyor (npm install)...
call npm install
if %errorlevel% neq 0 goto err_npm_install

:check_cloudflared
:: 5. Cloudflared araci (yalnizca giden 7844 portu acikken gerekir)
if exist "tools\cloudflared.exe" goto check_server
where cloudflared >nul 2>nul
if %errorlevel% equ 0 goto check_server

powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $c = New-Object Net.Sockets.TcpClient; $r = $c.BeginConnect('region1.v2.argotunnel.com',7844,$null,$null); if ($r.AsyncWaitHandle.WaitOne(4000) -and $c.Connected) { $c.Close(); exit 0 } else { $c.Close(); exit 1 } } catch { exit 1 }"
if %errorlevel% neq 0 goto check_server

echo [BILGI] Cloudflare Tunnel araci indiriliyor, lutfen bekleyin...
if not exist "tools" mkdir "tools"
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13; try { (New-Object System.Net.WebClient).DownloadFile('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', 'tools\cloudflared.exe') } catch { exit 1 }"

:check_server
:: 6. Node.js sunucusunu baslat
netstat -ano | findstr :3001 | findstr LISTENING >nul
if %errorlevel% equ 0 goto server_already_running

echo [1/2] Node.js API Sunucusu baslatiliyor - Port 3001...
start "CMMS API Sunucusu" cmd /k "npm start"
call :wait_server
goto start_tunnel

:server_already_running
echo [1/2] Node.js API Sunucusu zaten calisiyor - Port 3001.
goto start_tunnel

:start_tunnel
echo [2/2] Guvenli canli tunel kuruluyor...
echo.
echo  Bilgi: Bu agda Cloudflare Tunnel portu (7844) kapaliysa
echo  uygulama otomatik olarak 443 portunu kullanan yedek
echo  yontemlerle yayina alinir. Adres dogrulanmadan gosterilmez.
echo.

call node scripts\canli-tunel.js
if %errorlevel% neq 0 goto err_tunnel

echo.
echo Tunel kapatildi.
pause
exit /b 0

:wait_server
set /a _deneme=0
:wait_server_loop
set /a _deneme+=1
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 'http://localhost:3001/api/health'; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel% equ 0 exit /b 0
if %_deneme% geq 20 goto err_server_timeout
ping -n 3 127.0.0.1 >nul
goto wait_server_loop

:err_temp_zip
echo.
echo ================================================================
echo [HATA] ZIP DOSYASINDAN DOGRUDAN CALISTIRILAMAZ!
echo ================================================================
echo Lutfen zip dosyasina sag tiklayip "Tumunu Ayikla" (veya "Klasore Cikar")
echo secenegini kullanarak klasore cikartin, ardindan o klasordeki
echo canli-baslat.bat dosyasini calistirin.
echo.
pause
exit /b 1

:err_no_node
echo.
echo ================================================================
echo [HATA] Bilgisayarinizda Node.js KURULU DEGIL!
echo ================================================================
echo Bu sunucuyu kendi bilgisayarinizda calistirmak icin Node.js gereklidir.
echo Lutfen https://nodejs.org adresinden LTS surumunu indirip kurun,
echo ardindan bu dosyayi tekrar calistirin.
echo.
pause
exit /b 1

:err_no_backend
echo.
echo ================================================================
echo [HATA] "backend" klasoru bulunamadi!
echo ================================================================
echo canli-baslat.bat ana proje dizininde olmalidir.
echo.
pause
exit /b 1

:err_no_env
echo.
echo ================================================================
echo [HATA] backend\.env yapilandirma dosyasi bulunamadi!
echo ================================================================
echo Veritabani baglantisi icin backend\.env dosyasi gereklidir.
echo Lutfen .env dosyasini backend klasorune yerlestirin.
echo.
pause
exit /b 1

:err_npm_install
echo.
echo ================================================================
echo [HATA] npm install basarisiz oldu!
echo ================================================================
echo Internet baglantinizi ve Node.js kurulumunuzu kontrol edin.
echo.
pause
exit /b 1

:err_server_timeout
echo.
echo ================================================================
echo [HATA] API sunucusu 60 saniye icinde yanit vermedi!
echo ================================================================
echo Ayri acilan "CMMS API Sunucusu" penceresindeki hata mesajina bakin.
echo En sik nedenler: backend\.env icindeki DATABASE_URL / JWT_SECRET
echo eksik veya veritabanina erisim yok.
echo.
pause
exit /b 1

:err_tunnel
echo.
echo ================================================================
echo [HATA] Canli tunel kurulamadi!
echo ================================================================
echo Kontrol listesi:
echo  - Internet baglantisi var mi?
echo  - Guvenlik duvari 443 portundan cikisa izin veriyor mu?
echo  - Kurumsal proxy ayarlari engelliyor olabilir; IT departmaniniza
echo    basvurun veya ayni agdaki cihazlardan yerel adresi kullanin.
echo.
echo Ayni Wi-Fi agindaki cihazlar icin: http://BILGISAYAR-IP:3001
echo (IP adresini ogrenmek icin: ipconfig)
echo.
pause
exit /b 1
