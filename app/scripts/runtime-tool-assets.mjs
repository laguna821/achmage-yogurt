// Native and cross builds consume the same release assets without a GitHub API lookup.
const ytTag = '2026.12.06'
const ytAssets = {
  win32: ['yt-dlp.exe', 'ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5'],
  linux: ['yt-dlp_linux', 'babeaad74de6d6457ea026b3934fff8de57e0d65a353d93895957af07c427046'],
  darwin: ['yt-dlp_macos', '4cc85940e10e5d7f8705d1461dba87fda6d9f703fc3ea3de978349c4492c1417'],
}
const pyTag = '20261208'
// ffprobe-static's darwin/arm64 entry is an x86_64 executable.
export const macArmFfprobe = {
  name: 'ffprobe-darwin-arm64',
  url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-darwin-arm64',
  sha256: 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64',
}
const pythonAssets = {
  'win32-x64': ['x86_64-pc-windows-msvc', '6d098792842b513c60c6e96f087257553cc705b9e06e8d7a200e10021eaf1c05'],
  'linux-x64': ['x86_64-unknown-linux-gnu', '7bbc44ee15a9fc40f164506682064d1014695a9cbec99e3c1cba7ae7e37a2f4b'],
  'darwin-arm64': ['aarch64-apple-darwin', '84822e190b61355cb221ae0f376a29e386f0017e908876914c6bc0a15886b45a'],
  'darwin-x64': ['x86_64-apple-darwin', '6680a3d717b40d522eb4b5bc3ee564b12d78e1b9dfb4a04630d8f158640aa1d0'],
}

export function runtimeToolAssets(platform, arch) {
  const python = pythonAssets[platform + '-' + arch]
  if (!python) throw new Error('No pinned runtime tools for ' + platform + '/' + arch)
  const [ytName, ytSha] = ytAssets[platform]
  const [triple, pySha] = python
  const pyName = 'cpython-3.13.18+' + pyTag + '-' + triple + '-install_only_stripped.tar.gz'
  return {
    yt: { name: ytName, tag: ytTag, sha256: ytSha, url: 'https://github.com/yt-dlp/yt-dlp/releases/download/' + ytTag + '/' + ytName },
    python: { name: pyName, sha256: pySha, url: 'https://github.com/astral-sh/python-build-standalone/releases/download/' + pyTag + '/' + encodeURIComponent(pyName) },
  }
}
