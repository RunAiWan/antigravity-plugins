$ErrorActionPreference = 'Stop'

$repo = 'https://github.com/RunAiWan/antigravity-plugins.git'
$dir = Join-Path $HOME '.antigravity-plugins'

if ((Test-Path '.\install.mjs') -and (Test-Path '.\git-branches')) {
  & node '.\install.mjs' @args
  exit $LASTEXITCODE
}

if (Test-Path (Join-Path $dir '.git')) {
  & git -C $dir pull --ff-only
} else {
  if (Test-Path $dir) {
    Remove-Item -Recurse -Force $dir
  }
  & git clone --depth 1 $repo $dir
}

& node (Join-Path $dir 'install.mjs') @args
exit $LASTEXITCODE
