import { spawnSync } from 'node:child_process'

const scenario = process.argv[2]
const cases = {
  '1': {
    services: ['services/application-fee'],
    scope: 'Idempotent payment callback and conflicting-reference checks; not a real gateway.',
  },
  '2': {
    services: ['services/allocation-admit'],
    scope: 'Preference fallback, duplicate run and capacity concurrency checks; not a 900k load test.',
  },
  '4': {
    services: ['services/allocation-admit'],
    scope: 'Admit-card current/replaced/withdrawn checks; no worker-kill recovery is implemented.',
  },
  '7': {
    services: ['services/scanning-scoring'],
    scope: 'Duplicate/interrupted upload, structured scoring and worker retry checks.',
  },
  '10': {
    services: ['services/result-notification'],
    scope: 'Publication gate and numbered revision checks; scoring rules are exercised in scenario 7, but full changed-key re-scoring is not implemented.',
  },
}

if (scenario === '--help' || !scenario) {
  console.log('Usage: npm run scenario -- <1|2|4|7|10>')
  console.log('Runs the existing component integration suites relevant to a scenario, not a full end-to-end scale simulation.')
  process.exit(scenario === '--help' ? 0 : 1)
}

const selected = cases[scenario]
if (!selected) {
  console.error(`Unsupported scenario "${scenario}". Select 1, 2, 4, 7, or 10.`)
  process.exit(2)
}

console.log(`Scenario ${scenario}: ${selected.scope}`)
const root = process.cwd()
const command = process.platform === 'win32' ? 'cmd.exe' : 'npm'

for (const service of selected.services) {
  console.log(`\n=== ${service} ===`)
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
    console.error(`Could not run ${service}: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

console.log(`\nScenario ${scenario} component checks passed; this does not establish full workflow coverage.`)
