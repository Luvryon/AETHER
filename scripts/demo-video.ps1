# AETHER Demo Script - Kiroween Video
# Jalankan dari folder d:\luvsean
# Usage: .\scripts\demo-video.ps1

$ErrorActionPreference = "Continue"

function Banner {
  param($text)
  Write-Host ""
  Write-Host "================================================" -ForegroundColor DarkMagenta
  Write-Host "  $text" -ForegroundColor Magenta
  Write-Host "================================================" -ForegroundColor DarkMagenta
  Write-Host ""
}

function WaitEnter {
  param($msg)
  Write-Host ""
  Write-Host "  > $msg" -ForegroundColor Cyan
  Write-Host "    [Enter untuk lanjut]" -ForegroundColor DarkGray
  Read-Host | Out-Null
}

function MakeDummyChange {
  $file = "src\core\util.ts"
  $content = Get-Content $file -Raw
  if ($content -notmatch "demo-video") {
    Add-Content $file "`n// demo-video: context restored by AETHER resurrect"
  }
}

function CleanDummyChange {
  git checkout -- src/core/util.ts 2>$null
}

# =====================================================================
Banner "SCENE 1 - COFFIN: freeze your session"
# =====================================================================
WaitEnter "Jalankan: aether coffin"
node dist/index.js coffin "preparing Kiroween submission, mid-way on video demo"

# =====================================================================
Banner "SCENE 2 - RESURRECT: come back tomorrow"
# =====================================================================
WaitEnter "Jalankan: aether resurrect (tunjukkan: branch + open loops + next steps)"
node dist/index.js resurrect

# =====================================================================
Banner "SCENE 3 - SWEEP: hunt dead code"
# =====================================================================
WaitEnter "Jalankan: aether sweep src/"
node dist/index.js sweep src/

# =====================================================================
Banner "SCENE 4 - WHISPER: translate an error (offline!)"
# =====================================================================
WaitEnter "Jalankan: aether whisper"
node dist/index.js whisper "Cannot read properties of undefined (reading 'map')"

# =====================================================================
Banner "SCENE 5 - DRIFT: config mismatch detector"
# =====================================================================
WaitEnter "Jalankan: aether drift"
node dist/index.js drift

# =====================================================================
Banner "SCENE 6 - OATH: secrets REFUSED (momen terkuat!)"
# =====================================================================
WaitEnter "Coba stage .env - AETHER akan MENOLAK"
node dist/index.js oath add .env

# =====================================================================
Banner "SCENE 7 - OATH: normal commit flow"
# =====================================================================
Write-Host "  Membuat dummy change..." -ForegroundColor DarkGray
MakeDummyChange

WaitEnter "Jalankan: aether oath status"
node dist/index.js oath status

WaitEnter "Jalankan: aether oath add src/core/util.ts"
node dist/index.js oath add src/core/util.ts

WaitEnter "Jalankan: aether oath commit (tunjukkan preview lalu approve)"
node dist/index.js oath commit -m "docs: add context note for session resurrect"

Write-Host "  Membersihkan dummy change..." -ForegroundColor DarkGray
CleanDummyChange

# =====================================================================
Banner "SCENE 8 - CLOSING: semua ritual"
# =====================================================================
WaitEnter "Jalankan: aether --help"
node dist/index.js --help

Write-Host ""
Write-Host "  Demo selesai! Versi: " -ForegroundColor Green -NoNewline
node dist/index.js --version
Write-Host ""
