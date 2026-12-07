param(
    [string]$Message = "",
    [switch]$All,
    [switch]$Supabase,
    [switch]$Cloudflare,
    [switch]$NoCloudflare,
    [switch]$CloudflareOnly,
    [switch]$SkipChecks,
    [switch]$DryRun,
    [switch]$Auto,
    [switch]$PauseOnExit
)

$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

function Write-Banner {
    param([string]$Text)
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Cyan
    Write-Host "  $Text" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor Cyan
}

function Write-Step {
    param([string]$Step, [string]$Text)
    Write-Host ""
    Write-Host "[$Step] $Text" -ForegroundColor Yellow
}

function Write-Ok {
    param([string]$Text)
    Write-Host "  [OK] $Text" -ForegroundColor Green
}

function Write-Warn {
    param([string]$Text)
    Write-Host "  [!]  $Text" -ForegroundColor DarkYellow
}

function Write-Fail {
    param([string]$Text)
    Write-Host "  [LOI] $Text" -ForegroundColor Red
}

function Stop-WithError {
    param([string]$Reason)
    Write-Fail $Reason
    if ($PauseOnExit) {
        Write-Host ""
        Read-Host "Nhan Enter de dong cua so..." | Out-Null
    }
    exit 1
}

function Run-Cmd {
    param(
        [string]$Label,
        [scriptblock]$Command
    )
    Write-Host "  -> $Label..." -ForegroundColor Gray
    & $Command
    if ($LASTEXITCODE -ne 0) {
        Stop-WithError "Lenh that bai (exit $LASTEXITCODE): $Label"
    }
}

Write-Banner "CAP NHAT NHANH APP LOP 10T4 (SHIELD v3 AUTO-DEPLOY)"
Write-Host "  Thu muc : $ProjectRoot" -ForegroundColor Gray
if ($DryRun) {
    Write-Host "  Che do  : DRY-RUN (chi kiem tra, KHONG day code)" -ForegroundColor Magenta
}

# ==============================================================================
# BUOC 1: KIEM TRA BAO MAT CHONG LO KHOA (SHIELD v3 GUARD)
# ==============================================================================
Write-Step "1/6" "Kiem tra bao mat chong lo khoa (Shield v3 Guard)"

$envLocalPath = Join-Path $ProjectRoot ".env.local"
if (Test-Path $envLocalPath) {
    $envLines = Get-Content -Path $envLocalPath -Encoding UTF8
    foreach ($line in $envLines) {
        $trimmed = $line.Trim()
        if ($trimmed.StartsWith("#") -or $trimmed -eq "") { continue }
        if ($trimmed -match "^EXPO_PUBLIC_DRIVE_API_KEY\s*=\s*\S+" -or $trimmed -match "^EXPO_PUBLIC_DRIVE_API_URL\s*=\s*\S+") {
            Stop-WithError "PHAT HIEN KHOA DRIVE TRONG .env.local! Hay xoa EXPO_PUBLIC_DRIVE_API_KEY va EXPO_PUBLIC_DRIVE_API_URL truoc khi cap nhat."
        }
    }
    $hasServerMode = ($envLines | Where-Object { $_.Trim() -match "^EXPO_PUBLIC_SERVER_SECURITY_MODE\s*=\s*1\b" }).Count -gt 0
    if (-not $hasServerMode) {
        Write-Warn ".env.local chua bat EXPO_PUBLIC_SERVER_SECURITY_MODE=1 (ban tren Vercel van bat, nhung ban chay local nen bat)."
    } else {
        Write-Ok ".env.local sach khoa Drive & da bat EXPO_PUBLIC_SERVER_SECURITY_MODE=1"
    }
}

# Split forbidden signatures so this script never matches itself
$sigOldKey = "K8T4_SUPER_" + "SECRET_KEY_2026"
$sigOldGas = "AKfycbx1T-" + "yrqcdAbeWJoIT"
$sigNewGas = "AKfycbxwqpfM_" + "BWdKheni_xKtiuH"
$sigForbiddenList = @($sigOldKey, $sigOldGas, $sigNewGas)

$scanRoots = @("src", "public", "vercel.json", "netlify.toml", "driveUpload.js", "app.json")
$leakHits = @()
foreach ($rel in $scanRoots) {
    $full = Join-Path $ProjectRoot $rel
    if (-not (Test-Path $full)) { continue }
    $files = if (Test-Path $full -PathType Container) {
        Get-ChildItem -Path $full -Recurse -File
    } else {
        @(Get-Item $full)
    }
    foreach ($f in $files) {
        if ($f.Extension -in @(".png", ".jpg", ".jpeg", ".webp", ".ico", ".ttf", ".otf", ".woff", ".woff2", ".mp3", ".mp4", ".zip")) {
            continue
        }
        $raw = ""
        try {
            $raw = [System.IO.File]::ReadAllText($f.FullName, [System.Text.Encoding]::UTF8)
        } catch {
            continue
        }
        if (-not $raw) { continue }
        foreach ($sig in $sigForbiddenList) {
            if ($raw.Contains($sig)) {
                $leakHits += "$($f.FullName) (khop: $sig)"
            }
        }
    }
}

if ($leakHits.Count -gt 0) {
    Write-Fail "Phat hien du lieu nhay cam / khoa Drive bi lo trong ma nguon client:"
    $leakHits | ForEach-Object { Write-Host "    - $_" -ForegroundColor Red }
    Stop-WithError "Da chan cap nhat de bao ve he thong!"
}
Write-Ok "Ma nguon client sach 100% khoa bi mat & URL Apps Script"

# ==============================================================================
# BUOC 2: PHAN TICH CAC FILE DA THAY DOI
# ==============================================================================
Write-Step "2/6" "Phat hien cac thay doi trong du an"

$statusLines = @(git status --porcelain)
$hasChanges = $statusLines.Count -gt 0

$aheadCount = 0
try {
    $aheadRaw = git rev-list --count "origin/main..HEAD" 2>$null
    if ($LASTEXITCODE -eq 0 -and $aheadRaw) {
        $aheadCount = [int]$aheadRaw.Trim()
    }
} catch {
    $aheadCount = 0
}
$hasAhead = $aheadCount -gt 0

$changedPaths = @()
foreach ($line in $statusLines) {
    if ($line.Length -ge 4) {
        $changedPaths += $line.Substring(3).Trim().Trim('"')
    }
}

# Also include files in unpushed commits if any
if ($hasAhead) {
    $aheadFiles = @(git diff --name-only "origin/main..HEAD" 2>$null)
    $changedPaths += $aheadFiles
}

$functionsChanged = ($changedPaths | Where-Object { $_ -match "^supabase/functions/" }).Count -gt 0
$migrationsChanged = @($changedPaths | Where-Object { $_ -match "^supabase/migrations/.*\.sql$" } | Select-Object -Unique)
$gasChanged = ($changedPaths | Where-Object { $_ -match "google-apps-script-k8t4-drive\.gs$" }).Count -gt 0

$deploySupabase = $Supabase -or $All -or $functionsChanged
$deployCloudflare = if ($NoCloudflare) { $false } else { $true }
$forceEmptyVercelRebuild = $false

if ($CloudflareOnly) {
    $deploySupabase = $false
    $deployCloudflare = $true
} elseif ($hasChanges) {
    Write-Host "  Cac file thay doi chua luu Git ($($statusLines.Count) muc):" -ForegroundColor White
    $statusLines | Select-Object -First 20 | ForEach-Object { Write-Host "    $_" -ForegroundColor Gray }
    if ($statusLines.Count -gt 20) {
        Write-Host "    ... va $($statusLines.Count - 20) file khac" -ForegroundColor Gray
    }
} elseif ($hasAhead) {
    Write-Ok "Co $aheadCount commit dang cho day len GitHub"
} else {
    Write-Ok "Khong co file nao thay doi chua luu Git -> se build va cap nhat thang len Cloudflare."
    if (-not $All -and -not $Supabase -and -not $Cloudflare -and -not $DryRun -and -not $Auto) {
        Write-Host ""
        Write-Host "  Ban muon thuc hien thao tac nao?" -ForegroundColor White
        Write-Host "    [1] Build web (dist/) + Deploy len Cloudflare ngay (mac dinh)" -ForegroundColor Cyan
        Write-Host "    [2] Deploy lai 4 Supabase Edge Functions" -ForegroundColor Cyan
        Write-Host "    [3] Cap nhat tat ca (Cloudflare + 4 Supabase Edge Functions)" -ForegroundColor Cyan
        Write-Host "    [0] Thoat" -ForegroundColor Gray
        $choice = Read-Host "  Nhap lua chon (0-3, nhan Enter de chon 1)"
        switch ($choice.Trim()) {
            ""  { $deployCloudflare = $true }
            "1" { $deployCloudflare = $true }
            "2" { $deployCloudflare = $false; $deploySupabase = $true }
            "3" { $deployCloudflare = $true; $deploySupabase = $true }
            default {
                Write-Host "  Da thoat." -ForegroundColor Gray
                if ($PauseOnExit) { Read-Host "Nhan Enter de dong..." | Out-Null }
                exit 0
            }
        }
    }
}

Write-Host "  Ke hoach tu dong:" -ForegroundColor White
Write-Host "    - Luu & Day len GitHub (main)    : $(if (-not $CloudflareOnly -and ($hasChanges -or $hasAhead)) { 'CO' } else { 'Da dong bo' })" -ForegroundColor Gray
Write-Host "    - Build & Deploy len Cloudflare  : $(if ($deployCloudflare) { 'CO (npx wrangler deploy)' } else { 'Bo qua' })" -ForegroundColor Gray
Write-Host "    - Deploy Supabase Edge Functions : $(if ($deploySupabase) { 'CO (4 functions)' } else { 'Khong thay doi' })" -ForegroundColor Gray
Write-Host "    - SQL Migration moi              : $(if ($migrationsChanged.Count -gt 0) { $migrationsChanged -join ', ' } else { 'Khong co' })" -ForegroundColor Gray

# ==============================================================================
# BUOC 3: KIEM TRA TYPESCRIPT & TEST TU DONG
# ==============================================================================
Write-Step "3/6" "Kiem tra loi TypeScript & chay bo test bao mat"

if ($SkipChecks) {
    Write-Warn "Da bo qua kiem tra do co -SkipChecks"
} elseif ($hasChanges -or $hasAhead -or $deployCloudflare -or $DryRun) {
    Run-Cmd "Kiem tra TypeScript (npx tsc --noEmit)" { npx tsc --noEmit }
    Write-Ok "TypeScript: 0 loi"
    Run-Cmd "Chay bo test he thong (npm test)" { npm test }
    Write-Ok "Bo test: Dat 100%"
} else {
    Write-Ok "Bo qua tsc/test vi khong co thay doi code frontend"
}

if ($DryRun) {
    Write-Banner "DRY-RUN HOAN TAT - MOI KIEM TRA DEU DAT 100%!"
    exit 0
}

# ==============================================================================
# BUOC 4: COMMIT & PUSH LEN GITHUB (SAO LUU MA NGUON)
# ==============================================================================
Write-Step "4/6" "Luu lich su & day ma nguon len GitHub"

if (-not $CloudflareOnly -and ($hasChanges -or $forceEmptyVercelRebuild)) {
    $commitMsg = $Message.Trim()
    if (-not $commitMsg) {
        $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm"
        $defaultMsg = if ($forceEmptyVercelRebuild) {
            "chore: trigger Vercel redeploy ($timestamp)"
        } else {
            "update: cap nhat app-10t4 ($timestamp)"
        }

        if ($Auto) {
            $commitMsg = $defaultMsg
        } else {
            Write-Host "  Nhap ghi chu cap nhat (hoac nhan Enter luon de dung mac dinh):" -ForegroundColor White
            $userInput = Read-Host "  Ghi chu [$defaultMsg]"
            $commitMsg = if ($userInput.Trim()) { $userInput.Trim() } else { $defaultMsg }
        }
    }

    if ($hasChanges) {
        Run-Cmd "Dua tat ca thay doi vao staging (git add -A)" { git add -A }

        # Final staged-file secret guard
        $stagedFiles = @(git diff --cached --name-only)
        $forbiddenStaged = @($stagedFiles | Where-Object {
            (($_ -match "(^|/)\.env(\.|$)") -and ($_ -notmatch "\.env\.example$")) -or
            ($_ -match "\.(pem|key|jks|p12|mobileprovision)$")
        })
        if ($forbiddenStaged.Count -gt 0) {
            git reset HEAD -- $forbiddenStaged | Out-Null
            Stop-WithError "DA CHAN COMMIT vi phat hien file bi mat trong git staging: $($forbiddenStaged -join ', ')"
        }

        Run-Cmd "Tao commit: $commitMsg" { git commit -m $commitMsg }
    } elseif ($forceEmptyVercelRebuild) {
        Run-Cmd "Tao empty commit de ep Vercel build lai" { git commit --allow-empty -m $commitMsg }
    }

    Run-Cmd "Day len GitHub (git push origin main)" { git push origin main }
    Write-Ok "Da day ma nguon len GitHub (nhanh main)."
} elseif (-not $CloudflareOnly -and $hasAhead) {
    Run-Cmd "Day $aheadCount commit len GitHub (git push origin main)" { git push origin main }
    Write-Ok "Da day len GitHub (nhanh main)."
} else {
    Write-Ok "GitHub da o phien ban moi nhat"
}

# ==============================================================================
# BUOC 5: DEPLOY SUPABASE EDGE FUNCTIONS & NHAC SQL MIGRATION
# ==============================================================================
Write-Step "5/6" "Cap nhat Backend Supabase (Edge Functions & SQL)"

if ($deploySupabase) {
    Run-Cmd "Deploy pro-vault-verify" { npx supabase functions deploy pro-vault-verify --no-verify-jwt --use-api --yes }
    Run-Cmd "Deploy auth-gateway" { npx supabase functions deploy auth-gateway --no-verify-jwt --use-api --yes }
    Run-Cmd "Deploy security-trap" { npx supabase functions deploy security-trap --no-verify-jwt --use-api --yes }
    Run-Cmd "Deploy drive-proxy" { npx supabase functions deploy drive-proxy --use-api --yes }
    Write-Ok "Da deploy xong ca 4 Supabase Edge Functions Shield v3!"
} else {
    Write-Ok "Khong co thay doi trong supabase/functions/ (bo qua)"
}

if ($migrationsChanged.Count -gt 0) {
    Write-Warn "Phat hien file SQL migration thay doi/moi:"
    $migrationsChanged | ForEach-Object { Write-Host "    - $_" -ForegroundColor Yellow }
    $applySql = "n"
    if (-not $Auto) {
        $applySql = Read-Host "  Ban co muon chay cac file SQL nay len Supabase Production luon khong? (y/N)"
    }
    if ($applySql.Trim().ToLower() -eq "y") {
        foreach ($sqlFile in $migrationsChanged) {
            Run-Cmd "Chay SQL migration: $sqlFile" { npx supabase db query --remote --yes -f $sqlFile }
        }
        Write-Ok "Da ap dung xong SQL migration len Supabase Production!"
    } else {
        Write-Warn "Chua chay SQL len production. Khi can, chay: npx supabase db query --remote --yes -f <ten_file.sql>"
    }
}

# ==============================================================================
# BUOC 6: BUILD WEB SACH & DEPLOY LEN CLOUDFLARE + APPS SCRIPT
# ==============================================================================
Write-Step "6/6" "Build web sach (dist/) & Deploy len Cloudflare"

if ($deployCloudflare) {
    Run-Cmd "Build ban web sach vao thu muc dist/" { npx expo export --platform web }

    # Verify dist/ contains zero leaked Drive keys & has CSP in _headers
    $distJs = Get-ChildItem -Path (Join-Path $ProjectRoot "dist") -Recurse -File -Filter "*.js"
    $distLeak = 0
    foreach ($jf in $distJs) {
        $txt = ""
        try {
            $txt = [System.IO.File]::ReadAllText($jf.FullName, [System.Text.Encoding]::UTF8)
        } catch {
            continue
        }
        if ($txt -and ($txt.Contains($sigOldKey) -or $txt.Contains($sigOldGas) -or $txt.Contains($sigNewGas))) {
            $distLeak++
        }
    }
    if ($distLeak -gt 0) {
        Stop-WithError "PHAT HIEN KHOA LO TRONG THU MUC dist/! Da huy deploy Cloudflare."
    }
    $headersPath = Join-Path $ProjectRoot "dist\_headers"
    if (Test-Path $headersPath) {
        $hdrTxt = [System.IO.File]::ReadAllText($headersPath, [System.Text.Encoding]::UTF8)
        if ($hdrTxt.Contains("Content-Security-Policy")) {
            Write-Ok "Thu muc dist/ sach 100% khoa bi mat & da co CSP trong dist/_headers"
        } else {
            Write-Warn "dist/_headers chua thay dong Content-Security-Policy"
        }
    } else {
        Write-Ok "Thu muc dist/ sach 100% khoa bi mat"
    }

    # Auto-check Cloudflare Wrangler login; prompt browser login only once if not logged in
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $whoamiOut = (npx wrangler whoami 2>&1 | Out-String)
    $whoamiExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($whoamiExit -ne 0 -or $whoamiOut -match "not authenticated") {
        Write-Warn "May chua dang nhap Cloudflare Wrangler. Dang mo trinh duyet de dang nhap 1 lan..."
        Run-Cmd "Dang nhap Cloudflare (npx wrangler login)" { npx wrangler login }
    }

    Run-Cmd "Deploy dist/ len Cloudflare (npx wrangler deploy)" { npx wrangler deploy }
    Write-Ok "Da cap nhat thanh cong len Cloudflare!"
} else {
    Write-Ok "Bo qua Cloudflare (co co -NoCloudflare)"
}

if ($gasChanged) {
    $gasPath = Join-Path $ProjectRoot "scripts\google-apps-script-k8t4-drive.gs"
    if (Test-Path $gasPath) {
        [System.IO.File]::ReadAllText($gasPath, [System.Text.Encoding]::UTF8) | Set-Clipboard
        Write-Warn "File google-apps-script-k8t4-drive.gs da thay doi -> Da tu dong COPY ma moi vao Clipboard!"
        Write-Host "    Mo https://script.google.com -> Ctrl+A -> Ctrl+V -> Luu -> Trien khai Phien ban moi." -ForegroundColor Cyan
    }
}

Write-Banner "HOAN TAT CAP NHAT LEN CLOUDFLARE THANH CONG 100%!"
Write-Host "  Luu y bao mat  : Dam bao ten mien Cloudflare cua ban da co trong ALLOWED_ORIGINS tren Supabase." -ForegroundColor Gray
Write-Host ""

if ($PauseOnExit) {
    Read-Host "Nhan Enter de dong cua so..." | Out-Null
}
exit 0
