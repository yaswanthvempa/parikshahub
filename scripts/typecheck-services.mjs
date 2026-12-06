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
  console.log(`\n=== Type-check: ${service} ===`)
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npm'
  const commandArgs = process.platform === 'win32'
    ? ['/d', '/s', '/c', `npm.cmd run typecheck --prefix ${service}`]
    : ['run', 'typecheck', '--prefix', service]
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    env: { ...process.env, GOMAXPROCS: process.env.GOMAXPROCS ?? '2' },
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(`Could not type-check ${service}:`, result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

console.log('\nAll service type-checks passed.')
