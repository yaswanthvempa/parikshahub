import { performance } from 'node:perf_hooks'

const args = new Map(
  process.argv.slice(2).map((value) => {
    const [key, ...rest] = value.replace(/^--/, '').split('=')
    return [key, rest.join('=')]
  }),
)

if (args.has('help') || process.argv.length === 2) {
  console.log('Usage: npm run load:check -- --url=http://localhost:3002/health [--requests=100] [--concurrency=10] [--max-p95-ms=1000]')
  console.log('Only loopback /health URLs are accepted. Defaults are bounded to 100 requests and concurrency 10.')
  process.exit(args.has('help') ? 0 : 1)
}

let target
try {
  target = new URL(args.get('url') ?? '')
} catch {
  console.error('Provide a valid --url.')
  process.exit(2)
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
if (
  !['http:', 'https:'].includes(target.protocol) ||
  !loopbackHosts.has(target.hostname) ||
  target.pathname !== '/health' ||
  target.username ||
  target.password
) {
  console.error('For safety, load checks are restricted to a loopback /health URL without credentials.')
  process.exit(2)
}

function boundedInteger(name, fallback, minimum, maximum) {
  const parsed = Number(args.get(name) ?? fallback)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    console.error(`--${name} must be an integer from ${minimum} to ${maximum}.`)
    process.exit(2)
  }
  return parsed
}

const requests = boundedInteger('requests', 100, 1, 5000)
const concurrency = boundedInteger('concurrency', 10, 1, 25)
const maxP95Ms = boundedInteger('max-p95-ms', 1000, 1, 60000)
const latencies = []
let failures = 0
let cursor = 0
const startedAt = performance.now()

async function worker() {
  while (cursor < requests) {
    const requestNumber = cursor++
    const start = performance.now()
    try {
      const response = await fetch(target, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) {
        failures++
      }
      await response.arrayBuffer()
    } catch {
      failures++
    } finally {
      latencies[requestNumber] = performance.now() - start
    }
  }
}

await Promise.all(
  Array.from({ length: Math.min(concurrency, requests) }, () => worker()),
)
const elapsedMs = performance.now() - startedAt
const sorted = [...latencies].sort((a, b) => a - b)
const percentile = (fraction) => sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]
const p95Ms = percentile(0.95)
const throughput = (requests / elapsedMs) * 1000

console.log(`URL: ${target.origin}${target.pathname}`)
console.log(`Requests: ${requests}; concurrency: ${concurrency}; failures: ${failures}`)
console.log(`Latency ms: p50=${percentile(0.5).toFixed(1)} p95=${p95Ms.toFixed(1)} max=${sorted.at(-1).toFixed(1)}`)
console.log(`Throughput: ${throughput.toFixed(1)} requests/second`)
console.log(`Escalation threshold: any failure or p95 > ${maxP95Ms} ms`)

if (failures > 0 || p95Ms > maxP95Ms) {
  process.exitCode = 1
}
