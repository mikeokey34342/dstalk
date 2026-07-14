import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { spawnSync } from 'child_process'
import { listPackage } from '@electron/asar'
import electronFuses from '@electron/fuses'

const { FuseV1Options, getCurrentFuseWire } = electronFuses
const FUSE_DISABLED = '0'.charCodeAt(0)
const FUSE_ENABLED = '1'.charCodeAt(0)

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function runSmoke(executable, label) {
  const userData = mkdtempSync(join(tmpdir(), `dstalk-${label}-smoke-`))
  try {
    const smoke = spawnSync(executable, ['--dstalk-smoke-test'], {
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
      env: { ...process.env, DSTALK_USER_DATA_DIR: userData }
    })
    assert(
      smoke.status === 0,
      `${label} smoke test failed: ${smoke.error?.message || smoke.stderr || smoke.stdout}`
    )
    assert(existsSync(join(userData, 'memory.db')), `${label} did not create its Core database.`)
  } finally {
    rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
}

const dist = join(process.cwd(), 'dist')
const unpacked = join(dist, 'win-unpacked')
const executable = join(unpacked, 'Dstalk.exe')
const asarPath = join(unpacked, 'resources', 'app.asar')
const nativeModule = join(
  unpacked,
  'resources',
  'app.asar.unpacked',
  'node_modules',
  'better-sqlite3',
  'build',
  'Release',
  'better_sqlite3.node'
)

assert(existsSync(executable), 'Missing unpacked Dstalk executable.')
assert(existsSync(asarPath), 'Missing app.asar.')
assert(existsSync(nativeModule), 'better-sqlite3 was not unpacked.')
const files = listPackage(asarPath)
assert(
  files.some((file) => file.replaceAll('\\', '/') === '/out/main/core.js'),
  'Core utility-process entry is missing from ASAR.'
)

const fuses = await getCurrentFuseWire(executable)
assert(fuses[FuseV1Options.RunAsNode] === FUSE_DISABLED, 'RunAsNode fuse is not disabled.')
assert(
  fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable] === FUSE_DISABLED,
  'NODE_OPTIONS fuse is not disabled.'
)
assert(
  fuses[FuseV1Options.EnableNodeCliInspectArguments] === FUSE_DISABLED,
  'Node inspect fuse is not disabled.'
)
assert(
  fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === FUSE_ENABLED,
  'Embedded ASAR integrity validation is not enabled.'
)
assert(
  fuses[FuseV1Options.OnlyLoadAppFromAsar] === FUSE_ENABLED,
  'OnlyLoadAppFromAsar is not enabled.'
)

const artifacts = readdirSync(dist)
const zipName = artifacts.find((name) => name.endsWith('.zip'))
const installerName = artifacts.find((name) => name.endsWith('.exe') && name.includes('setup'))
assert(zipName, 'Missing ZIP artifact.')
assert(installerName, 'Missing installer artifact.')
assert(zipName.includes('unsigned'), 'Unsigned ZIP is not clearly labeled.')
assert(installerName.includes('unsigned'), 'Unsigned installer is not clearly labeled.')

runSmoke(executable, 'unpacked')

const staging = mkdtempSync(join(tmpdir(), 'dstalk-release-artifacts-'))
try {
  const portableDir = join(staging, 'portable')
  mkdirSync(portableDir)
  const extract = spawnSync(
    'tar.exe',
    ['-xf', join(dist, zipName), '-C', portableDir],
    { encoding: 'utf8', timeout: 120_000, windowsHide: true }
  )
  assert(
    extract.status === 0,
    `Could not extract portable ZIP: ${extract.error?.message || extract.stderr || extract.stdout}`
  )
  runSmoke(join(portableDir, 'Dstalk.exe'), 'portable')

  const installDir = join(staging, 'installed')
  const install = spawnSync(join(dist, installerName), ['/S', `/D=${installDir}`], {
    encoding: 'utf8',
    timeout: 180_000,
    windowsHide: true
  })
  assert(
    install.status === 0,
    `Silent installer failed (status=${String(install.status)}, signal=${String(install.signal)}): ${install.error?.message || install.stderr || install.stdout}`
  )
  const installedExecutable = join(installDir, 'Dstalk.exe')
  assert(existsSync(installedExecutable), 'Silent installer did not create Dstalk.exe.')
  runSmoke(installedExecutable, 'installed')
  assert(
    readdirSync(installDir).some((name) => /^uninstall.*\.exe$/i.test(name)),
    'Installed package is missing its uninstaller.'
  )
} finally {
  rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}

console.log(
  `Verified ${basename(installerName)}, ${basename(zipName)}, ASAR/Core/native SQLite, Electron fuses, and unpacked/portable/installed startup.`
)
