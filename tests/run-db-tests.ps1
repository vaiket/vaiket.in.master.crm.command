param(
  [int]$Port = 55432,
  [string]$User = 'postgres',
  [string]$PostgresBin = 'C:\Program Files\PostgreSQL\18\bin'
)
$ErrorActionPreference = 'Stop'
if ($Port -lt 1 -or $Port -gt 65535 -or $User -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw 'Invalid local database connection.' }
$name = 'crm_m1_' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$psql = Join-Path $PostgresBin 'psql.exe'
$createdb = Join-Path $PostgresBin 'createdb.exe'
$dropdb = Join-Path $PostgresBin 'dropdb.exe'
& $createdb -h 127.0.0.1 -p $Port -U $User $name
if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated test database.' }
try {
Write-Output "Testing on disposable local database $name"
function Invoke-SqlFile([string]$file) {
  & $psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p $Port -U $User -d $name -f $file | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "SQL test failed: $file" }
  Write-Output "PASS $file"
}
Invoke-SqlFile 'tests/sql/bootstrap.sql'
Get-ChildItem 'supabase/migrations/*.sql' | Sort-Object Name | ForEach-Object { Invoke-SqlFile $_.FullName }
Invoke-SqlFile 'tests/sql/milestone01_security_calls.sql'
Invoke-SqlFile 'tests/sql/milestone01_import_knowledge.sql'
Invoke-SqlFile 'tests/sql/milestone01_access_queue.sql'
$env:PSQL_BIN = $psql
$env:CRM_TEST_DB_URL = "postgresql://$User@127.0.0.1`:$Port/$name"
node tests/integration/concurrent-admission.mjs
if ($LASTEXITCODE -ne 0) { throw 'Concurrent admission test failed.' }
node scripts/generate-db-types.mjs
if ($LASTEXITCODE -ne 0) { throw 'Database type generation failed.' }
Write-Output "All isolated database checks passed on $name"
} finally {
  & $dropdb -h 127.0.0.1 -p $Port -U $User $name
  if ($LASTEXITCODE -ne 0) { Write-Warning "Disposable database $name needs manual cleanup." }
}
