<#
.SYNOPSIS
  Отправляет проект SEE на сервер через git push. Сервер сам пересобирает Docker и откатывается при ошибке.

.EXAMPLE
  # первый раз: указать сервер (сохранится в git remote "prod")
  .\deploy\git\deploy.ps1 -Server deploy@203.0.113.10

  # дальше просто
  .\deploy\git\deploy.ps1
  .\deploy\git\deploy.ps1 -Message "Новый экран профиля"

.PARAMETER Server   user@host вашего сервера (нужен только при первом запуске)
.PARAMETER Port     SSH-порт, по умолчанию 22
.PARAMETER Message  Текст коммита для незакоммиченных изменений
.PARAMETER NoCommit Не коммитить автоматически: отправить только уже сделанные коммиты
#>
[CmdletBinding()]
param(
  [string]$Server,
  [int]$Port = 22,
  [string]$Message,
  [switch]$NoCommit
)

# Continue: git пишет обычный прогресс в stderr, это не ошибка. Коды возврата проверяем сами.
$ErrorActionPreference = 'Continue'
$Branch = 'main'
$Remote = 'prod'

function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Fail($t) { Write-Host "Ошибка: $t" -ForegroundColor Red; exit 1 }
function Invoke-Git { & git @args; if ($LASTEXITCODE -ne 0) { Fail "git $($args -join ' ') завершился с кодом $LASTEXITCODE" } }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git не найден. Установите: winget install --id Git.Git -e' }
if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { Fail 'ssh не найден. Включите OpenSSH Client в "Дополнительные компоненты" Windows' }

# корень проекта = две папки выше этого скрипта
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
Set-Location $Root
if (-not (Test-Path 'package.json') -or -not (Test-Path 'server')) { Fail "не похоже на проект SEE: $Root" }

# --- репозиторий ---
if (-not (Test-Path '.git')) {
  Step 'Создаю локальный git-репозиторий'
  Invoke-Git init -q -b $Branch
}
if (-not (& git config user.name))  { Fail 'задайте имя: git config --global user.name "Pavel"' }
if (-not (& git config user.email)) { Fail 'задайте почту: git config --global user.email "you@example.com"' }

$current = (& git rev-parse --abbrev-ref HEAD 2>$null)
if ($current -and $current -ne 'HEAD' -and $current -ne $Branch) { Fail "вы на ветке '$current'. Деплоится только '$Branch': git switch $Branch" }

# --- защита секретов ---
$secrets = @('.env', 'server/.env') | Where-Object { $null = & git ls-files --error-unmatch $_ 2>$null; $LASTEXITCODE -eq 0 }
if ($secrets) { Fail "в git попали секреты: $($secrets -join ', '). Уберите: git rm --cached $($secrets -join ' ') и сделайте коммит" }

# --- remote ---
$url = (& git remote get-url $Remote 2>$null)
if ($Server) {
  if ($Server -notmatch '^[^@\s]+@[^@\s:/]+$') { Fail "формат -Server: user@host (без пути), получено '$Server'" }
  $newUrl = "ssh://$Server`:$Port/~/see.git"
  if ($url) { Invoke-Git remote set-url $Remote $newUrl } else { Invoke-Git remote add $Remote $newUrl }
  $url = $newUrl
}
if (-not $url) { Fail 'сервер не задан. Первый запуск: .\deploy\git\deploy.ps1 -Server deploy@IP_СЕРВЕРА' }

# --- коммит ---
$dirty = & git status --porcelain
if ($dirty) {
  if ($NoCommit) { Fail 'есть незакоммиченные изменения (запущено с -NoCommit)' }
  Step 'Коммичу изменения'
  & git status --short
  if (-not $Message) { $Message = "Deploy $(Get-Date -Format 'yyyy-MM-dd HH:mm')" }
  Invoke-Git add -A
  Invoke-Git commit -q -m $Message
}
if (-not (& git rev-parse --verify -q HEAD)) { Fail 'нет ни одного коммита для отправки' }

# --- отправка ---
$head = (& git rev-parse --short HEAD)
Step "Отправляю $head на $url"
Write-Host 'Сборка на сервере идёт прямо сейчас, вывод ниже (первый раз 3–5 минут).' -ForegroundColor DarkGray
# Хук на сервере не может «отменить» push, поэтому успех деплоя определяем по его выводу.
$out = & git push $Remote "${Branch}:${Branch}" 2>&1 | ForEach-Object { $line = "$_"; Write-Host $line; $line }
$code = $LASTEXITCODE
$text = $out -join "`n"
$hostOnly = ($url -replace '^ssh://','') -replace ':\d+/.*$',''

if ($code -ne 0) { Fail "git push завершился с кодом $code (нет доступа по SSH или репозиторий на сервере не создан?)" }
if ($text -match '\[deploy\] FAILED') {
  Write-Host "`nДеплой не прошёл. Если был откат — на сайте осталась прошлая версия." -ForegroundColor Red
  Write-Host "Логи: ssh $hostOnly `"cd /opt/see && docker compose logs --tail=100`"" -ForegroundColor DarkGray
  exit 1
}
if ($text -match '\[deploy\] OK') { Write-Host "`nГотово: $head на сервере и работает." -ForegroundColor Green; exit 0 }
if ($text -match 'Everything up-to-date') { Write-Host "`nНечего отправлять: на сервере уже $head." -ForegroundColor Yellow; exit 0 }
Write-Host "`nPush прошёл, но ответа деплоя не видно. Проверьте: ssh $hostOnly `"tail -20 ~/see.git/deploy.log`"" -ForegroundColor Yellow
