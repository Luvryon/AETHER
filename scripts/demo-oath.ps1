# Demo AETHER OATH - clean repo khusus video
# Usage: .\scripts\demo-oath.ps1

$AETHER = "node $PSScriptRoot\..\dist\index.js"
$DEMO_DIR = "$env:TEMP\aether-demo-oath"

Write-Host ""
Write-Host "=== Setup demo repo ===" -ForegroundColor Magenta

# Bersihkan kalau ada sisa
if (Test-Path $DEMO_DIR) { Remove-Item -Recurse -Force $DEMO_DIR }
New-Item -ItemType Directory -Path $DEMO_DIR | Out-Null

# Init git
git init $DEMO_DIR | Out-Null
git -C $DEMO_DIR config user.email "demo@aether.dev"
git -C $DEMO_DIR config user.name "AETHER Demo"

# Buat file awal
@"
export function log(msg: string) {
  console.log(`[info] ${msg}`);
}

export function warn(msg: string) {
  console.warn(`[warn] ${msg}`);
}

function legacyDebug(msg: string) {
  console.log(msg);
}
"@ | Set-Content "$DEMO_DIR\src\logger.ts"

@"
import { log } from './logger';
log('app started');
"@ | Set-Content "$DEMO_DIR\src\index.ts"

# Commit awal biar ada history
git -C $DEMO_DIR add .
git -C $DEMO_DIR commit -m "init: initial project setup" | Out-Null

Write-Host "Demo repo siap di $DEMO_DIR" -ForegroundColor Green
Write-Host ""

# =====================================================================
Write-Host "=== SCENE: aether oath status ===" -ForegroundColor Cyan
Write-Host "[Enter untuk lanjut]" -ForegroundColor DarkGray
Read-Host | Out-Null

# Buat perubahan
@"
export function log(msg: string, level = "info") {
  console.log(`[${level}] ${msg}`);
}

export function warn(msg: string) {
  console.warn(`[warn] ${msg}`);
}
"@ | Set-Content "$DEMO_DIR\src\logger.ts"

Invoke-Expression "$AETHER oath status" 2>&1 | ForEach-Object { Write-Host $_ }

# =====================================================================
Write-Host ""
Write-Host "=== SCENE: aether oath add - normal file ===" -ForegroundColor Cyan
Write-Host "[Enter untuk lanjut]" -ForegroundColor DarkGray
Read-Host | Out-Null

Set-Location $DEMO_DIR
Invoke-Expression "$AETHER oath add src/logger.ts"

# =====================================================================
Write-Host ""
Write-Host "=== SCENE: aether oath add .env - DITOLAK! ===" -ForegroundColor Cyan
Write-Host "[Enter untuk lanjut]" -ForegroundColor DarkGray
Read-Host | Out-Null

"NEBIUS_API_KEY=sk-real-secret-key-12345" | Set-Content "$DEMO_DIR\.env"
Invoke-Expression "$AETHER oath add .env"

# =====================================================================
Write-Host ""
Write-Host "=== SCENE: aether oath commit - pesan bagus ===" -ForegroundColor Cyan
Write-Host "[Enter untuk lanjut]" -ForegroundColor DarkGray
Read-Host | Out-Null

Invoke-Expression "$AETHER oath commit -m `"fix(logger): add level param to log function`" --yes"

# =====================================================================
Write-Host ""
Write-Host "=== SCENE: aether oath commit - pesan buruk (DITOLAK) ===" -ForegroundColor Cyan
Write-Host "[Enter untuk lanjut]" -ForegroundColor DarkGray
Read-Host | Out-Null

"export const version = '2.0.0';" | Set-Content "$DEMO_DIR\src\version.ts"
Invoke-Expression "$AETHER oath add src/version.ts"
Invoke-Expression "$AETHER oath commit -m `"fix bug`""

Write-Host ""
Write-Host "=== Demo oath selesai! ===" -ForegroundColor Green
Set-Location d:\luvsean
