import { existsSync, unlinkSync, writeFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'

const traditional = Boolean(process.env.CSC_LINK && process.env.CSC_KEY_PASSWORD)
const azureNames = [
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_CODE_SIGNING_ENDPOINT',
  'AZURE_CODE_SIGNING_ACCOUNT_NAME',
  'AZURE_CERTIFICATE_PROFILE_NAME',
  'AZURE_PUBLISHER_NAME'
]
const azure = azureNames.every((name) => Boolean(process.env[name]))

if (!traditional && !azure) {
  console.error(
    'Signed packaging requires CSC_LINK + CSC_KEY_PASSWORD or the complete Azure Trusted Signing environment.'
  )
  process.exit(2)
}

const builder = join('node_modules', 'electron-builder', 'cli.js')
if (!existsSync(builder)) {
  console.error('electron-builder is not installed.')
  process.exit(2)
}

const npmCli = process.env.npm_execpath
if (!npmCli || !existsSync(npmCli)) {
  console.error('Unable to locate the npm CLI for the signed build prerequisites.')
  process.exit(2)
}

function runNodeScript(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: 'inherit',
    shell: false,
    env: process.env
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

runNodeScript(npmCli, ['run', 'rebuild:native'])
runNodeScript(npmCli, ['run', 'build'])

let config = 'electron-builder.signed.yml'
const generated = join(process.cwd(), '.electron-builder.azure.generated.json')
if (azure) {
  writeFileSync(
    generated,
    JSON.stringify(
      {
        extends: './electron-builder.signed.yml',
        win: {
          azureSignOptions: {
            endpoint: process.env.AZURE_CODE_SIGNING_ENDPOINT,
            codeSigningAccountName: process.env.AZURE_CODE_SIGNING_ACCOUNT_NAME,
            certificateProfileName: process.env.AZURE_CERTIFICATE_PROFILE_NAME,
            publisherName: process.env.AZURE_PUBLISHER_NAME
          }
        }
      },
      null,
      2
    )
  )
  config = generated
}

try {
  const result = spawnSync(process.execPath, [builder, '--config', config, '--win', '--x64'], {
    stdio: 'inherit',
    shell: false,
    env: process.env
  })
  process.exitCode = result.status ?? 1
} finally {
  if (existsSync(generated)) unlinkSync(generated)
}
