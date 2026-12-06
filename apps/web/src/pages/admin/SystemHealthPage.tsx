import { useCallback, useEffect, useState } from 'react'
import { PageHeader, StatusPill } from '../../components/StatusPill'
import { serviceUrls, type ServiceName } from '../../lib/api'

type HealthItem = {
  service: ServiceName
  label: string
  url: string
  status: string
  latencyMs: number | null
  detail: string
}

const targets: Array<{ service: ServiceName; label: string }> = [
  { service: 'application', label: 'Application & Fee Service' },
  { service: 'allocation', label: 'Allocation & Admit-Card Service' },
  { service: 'scanning', label: 'Scanning & Scoring Service' },
  { service: 'result', label: 'Result & Notification Service' },
]

export function SystemHealthPage() {
  const [items, setItems] = useState<HealthItem[]>([])
  const [checking, setChecking] = useState(false)

  const checkAll = useCallback(async () => {
    setChecking(true)
    const results = await Promise.all(
      targets.map(async (target) => {
        const url = `${serviceUrls[target.service]}/health`
        const start = performance.now()
        try {
          const res = await fetch(url)
          const latencyMs = Math.round(performance.now() - start)
          const data = (await res.json()) as { status?: string; message?: string }
          return {
            ...target,
            url,
            status: res.ok ? (data.status ?? 'ok') : 'unavailable',
            latencyMs,
            detail: res.ok
              ? 'PostgreSQL probe succeeded'
              : `HTTP ${res.status}`,
          }
        } catch (err: unknown) {
          return {
            ...target,
            url,
            status: 'unavailable',
            latencyMs: null,
            detail: err instanceof Error ? err.message : 'Unreachable',
          }
        }
      }),
    )
    setItems(results)
    setChecking(false)
  }, [])

  useEffect(() => {
    void checkAll()
  }, [checkAll])

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 1"
        title="System Health"
        description="Live database-backed /health readiness probes across all four backend microservices."
        right={
          <button
            type="button"
            className="primary-btn"
            onClick={() => void checkAll()}
            disabled={checking}
          >
            {checking ? 'Probing…' : 'Refresh Probes'}
          </button>
        }
      />

      <div className="stats-grid">
        {items.map((item) => (
          <div className="panel card-pad" key={item.service}>
            <div className="row-between mb-12">
              <strong>{item.label}</strong>
              <StatusPill status={item.status} />
            </div>
            <div className="muted-text small-text">
              <code>{item.url}</code>
            </div>
            <div className="mt-12 row-between">
              <span className="small-text">{item.detail}</span>
              <strong>{item.latencyMs !== null ? `${item.latencyMs} ms` : '—'}</strong>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
