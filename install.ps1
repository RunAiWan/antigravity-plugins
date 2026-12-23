& {
  $ErrorActionPreference = 'Continue'

  $repo = 'https://github.com/RunAiWan/antigravity-plugins.git'
  $mirror = "https://ghfast.top/$repo"
  $dir = Join-Path $HOME '.antigravity-plugins'

  if ((Test-Path '.\install.mjs') -and (Test-Path '.\git-branches')) {
    & node '.\install.mjs' @args
    return
  }

  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host '[Info] git not found, falling back to update.js...'
    irm 'https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js' | node
    return
  }

  if (Test-Path (Join-Path $dir '.git')) {
    & git -C $dir pull --ff-only
    if ($LASTEXITCODE -ne 0) {
      Write-Host 'Direct git pull failed, retrying via mirror...'
      & git -C $dir fetch --depth 1 $mirror main
      if ($LASTEXITCODE -ne 0) { return }
      & git -C $dir reset --hard FETCH_HEAD
      if ($LASTEXITCODE -ne 0) { return }
    }
  } else {
    if (Test-Path $dir) {
      Remove-Item -Recurse -Force $dir
    }
    & git clone --depth 1 $repo $dir
    if ($LASTEXITCODE -ne 0) {
      Write-Host 'Direct git clone failed, retrying via mirror...'
      if (Test-Path $dir) {
        Remove-Item -Recurse -Force $dir
      }
      & git clone --depth 1 $mirror $dir
      if ($LASTEXITCODE -ne 0) { return }
    }
  }

  & node (Join-Path $dir 'install.mjs') @args
} @args
