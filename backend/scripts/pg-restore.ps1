param(
    [Parameter(Mandatory = $true)]
    [string]$BackupFile,
    [string]$DatabaseUrl = $env:DATABASE_URL
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) {
    throw "Cần đặt DATABASE_URL hoặc truyền -DatabaseUrl."
}
if (-not (Test-Path -LiteralPath $BackupFile -PathType Leaf)) {
    throw "Không tìm thấy file sao lưu: $BackupFile"
}
Write-Host "Đang khôi phục PostgreSQL từ $BackupFile"
& psql -X --single-transaction -v ON_ERROR_STOP=1 --dbname="$DatabaseUrl" --file="$BackupFile"
if ($LASTEXITCODE -ne 0) {
    throw "psql thất bại (mã thoát $LASTEXITCODE)."
}
Write-Host "Đã khôi phục xong."
