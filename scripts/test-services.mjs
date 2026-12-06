import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const services = [
  'services/application-fee',
  'services/allocation-admit',
  'services/scanning-scoring',
  'services/result-notification',
]
for (const service of services) {
  console.log(`\n=== Tests: ${service} ===`)
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npm'
  const commandArgs = process.platform === 'win32'
    ? ['/d', '/s', '/c', `npm.cmd test --prefix ${service}`]
    : ['test', '--prefix', service]
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    env: {
      ...process.env,
      MINIO_ENDPOINT: process.env.MINIO_ENDPOINT ?? 'localhost',
    },
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(`Could not run tests for ${service}:`, result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

console.log('\nAll service test commands passed.')
