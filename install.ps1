$ErrorActionPreference = 'Stop'

$repo = 'https://github.com/RunAiWan/antigravity-plugins.git'
$mirror = "https://ghfast.top/$repo"
$dir = Join-Path $HOME '.antigravity-plugins'

if ((Test-Path '.\install.mjs') -and (Test-Path '.\git-branches')) {
  & node '.\install.mjs' @args
  exit $LASTEXITCODE
}

if (Test-Path (Join-Path $dir '.git')) {
  & git -C $dir pull --ff-only 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'Direct git pull failed, retrying via mirror...'
    & git -C $dir fetch --depth 1 $mirror main
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & git -C $dir reset --hard FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
} else {
  if (Test-Path $dir) {
    Remove-Item -Recurse -Force $dir
  }
  & git clone --depth 1 $repo $dir 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'Direct git clone failed, retrying via mirror...'
    if (Test-Path $dir) {
      Remove-Item -Recurse -Force $dir
    }
    & git clone --depth 1 $mirror $dir
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
}

& node (Join-Path $dir 'install.mjs') @args
exit $LASTEXITCODE
