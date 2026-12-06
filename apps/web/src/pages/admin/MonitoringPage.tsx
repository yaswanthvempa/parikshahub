import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest, type ServiceName } from '../../lib/api'

type MonitorSnapshot = {
  service: string
  outboxPending?: number
  outboxPublished?: number
  inboxProcessed?: number
  sheetsTotal?: number
  sheetsProcessed?: number
  rawScoresCount?: number
  revisionsCount?: number
  notificationsDelivered?: number
  notificationsFailed?: number
}

export function MonitoringPage() {
  const [snapshots, setSnapshots] = useState<Array<{ name: ServiceName; data?: MonitorSnapshot; error?: string }>>([])
  const [loading, setLoading] = useState(false)

  const loadMonitoring = useCallback(async () => {
    setLoading(true)
    const services: ServiceName[] = ['application', 'allocation', 'scanning', 'result']
    const res = await Promise.all(
      services.map(async (name) => {
        try {
          const data = await apiRequest<MonitorSnapshot>(name, '/api/monitoring')
          return { name, data }
        } catch (err: unknown) {
          return {
            name,
            error: err instanceof Error ? err.message : 'Monitoring endpoint error',
          }
        }
      }),
    )
    setSnapshots(res)
    setLoading(false)
  }, [])

  useEffect(() => {
    void loadMonitoring()
  }, [loadMonitoring])

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 12"
        title="Service & Worker Monitoring"
        description="Inspect transactional outbox queues, inbox deduplication counters, and worker processing totals."
        right={
          <button
            type="button"
            className="primary-btn"
            onClick={() => void loadMonitoring()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh Metrics'}
          </button>
        }
      />

      <div className="content-grid">
        {snapshots.map((item) => (
          <section className="panel card-pad" key={item.name}>
            <div className="panel-heading">
              <div>
                <h2 style={{ textTransform: 'capitalize' }}>{item.name} Service</h2>
                <p>Outbox / Inbox &amp; Worker throughput</p>
              </div>
              <StatusPill status={item.data ? 'ok' : 'unavailable'} />
            </div>
            {item.error ? (
              <AlertBox kind="error">{item.error}</AlertBox>
            ) : item.data ? (
              <div className="kv-grid">
                <div>
                  <span className="kv-label">Outbox Pending</span>
                  <strong>{item.data.outboxPending ?? 0}</strong>
                </div>
                <div>
                  <span className="kv-label">Outbox Published</span>
                  <strong>{item.data.outboxPublished ?? 0}</strong>
                </div>
                {item.data.inboxProcessed !== undefined && (
                  <div>
                    <span className="kv-label">Inbox Processed</span>
                    <strong>{item.data.inboxProcessed}</strong>
                  </div>
                )}
                {item.data.sheetsTotal !== undefined && (
                  <div>
                    <span className="kv-label">Scanned Sheets</span>
                    <strong>
                      {item.data.sheetsProcessed ?? 0} / {item.data.sheetsTotal}
                    </strong>
                  </div>
                )}
                {item.data.rawScoresCount !== undefined && (
                  <div>
                    <span className="kv-label">Projected Raw Scores</span>
                    <strong>{item.data.rawScoresCount}</strong>
                  </div>
                )}
                {item.data.notificationsDelivered !== undefined && (
                  <div>
                    <span className="kv-label">Notifications (Delivered / Failed)</span>
                    <strong>
                      {item.data.notificationsDelivered} / {item.data.notificationsFailed ?? 0}
                    </strong>
                  </div>
                )}
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  )
}
