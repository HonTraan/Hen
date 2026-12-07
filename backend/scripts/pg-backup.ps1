param(
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$OutputDir = "backups"
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) {
    throw "Cần đặt DATABASE_URL hoặc truyền -DatabaseUrl."
}
if (-not (Test-Path -LiteralPath $OutputDir -PathType Container)) {
    New-Item -ItemType Directory -Path $OutputDir | Out-Null
}
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss_fff"
$outFile = Join-Path $OutputDir "hen_backup_$timestamp.sql"
$partialFile = "$outFile.$([Guid]::NewGuid()).partial"
Write-Host "Đang sao lưu PostgreSQL -> $outFile"
try {
    & pg_dump --clean --if-exists --no-owner --no-privileges --dbname="$DatabaseUrl" --file="$partialFile"
    if ($LASTEXITCODE -ne 0) {
        throw "pg_dump thất bại (mã thoát $LASTEXITCODE)."
    }
    Move-Item -LiteralPath $partialFile -Destination $outFile
} finally {
    if (Test-Path -LiteralPath $partialFile) {
        Remove-Item -LiteralPath $partialFile
    }
}
Write-Host "Hoàn tất: $outFile"
