import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type NotificationRow = {
  notificationId: string
  candidateId: string
  revisionId: string
  channel: string
  status: string
  attempts: number
  failureReason: string | null
  updatedAt: string
}

type AttemptRow = {
  attemptNumber: number
  provider: string
  outcome: string
  errorMessage: string | null
  attemptedAt: string
  receiptAt: string | null
}

export function NotificationsPage() {
  const [rows, setRows] = useState<NotificationRow[]>([])
  const [attemptsById, setAttemptsById] = useState<Record<string, AttemptRow[]>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadNotifications = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiRequest<{ notifications: NotificationRow[] }>(
        'result',
        '/api/notifications',
      )
      setRows(res.notifications)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadNotifications()
  }, [loadNotifications])

  async function toggleAttempts(notificationId: string) {
    if (attemptsById[notificationId]) {
      const copy = { ...attemptsById }
      delete copy[notificationId]
      setAttemptsById(copy)
      return
    }
    try {
      const res = await apiRequest<{ attempts: AttemptRow[] }>(
        'result',
        `/api/notifications/${notificationId}/attempts`,
      )
      setAttemptsById((prev) => ({ ...prev, [notificationId]: res.attempts }))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load attempts.')
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 11"
        title="Notification Delivery Status"
        description="Track deduplicated SMS and WhatsApp simulator deliveries per candidate and revision (phone numbers are masked/omitted)."
        right={
          <button type="button" className="primary-btn" onClick={() => void loadNotifications()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        }
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <section className="panel card-pad">
        {rows.length === 0 ? (
          <p className="muted-text">No notification records yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Candidate UUID</th>
                  <th>Channel</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Failure Detail</th>
                  <th>Audit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((n) => (
                  <>
                    <tr key={n.notificationId}>
                      <td>
                        <code>{n.candidateId}</code>
                      </td>
                      <td>{n.channel.toUpperCase()}</td>
                      <td>
                        <StatusPill status={n.status} />
                      </td>
                      <td>{n.attempts}</td>
                      <td className="small-text">{n.failureReason ?? '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => void toggleAttempts(n.notificationId)}
                        >
                          {attemptsById[n.notificationId] ? 'Hide' : 'Attempts'}
                        </button>
                      </td>
                    </tr>
                    {attemptsById[n.notificationId] && (
                      <tr key={`${n.notificationId}-attempts`}>
                        <td colSpan={6}>
                          <div className="sub-card">
                            {attemptsById[n.notificationId].length === 0 ? (
                              <span className="muted-text small-text">No attempts recorded yet.</span>
                            ) : (
                              attemptsById[n.notificationId].map((a) => (
                                <div key={a.attemptNumber} className="small-text">
                                  Attempt #{a.attemptNumber} · {a.provider} ·{' '}
                                  <strong>{a.outcome}</strong>
                                  {a.errorMessage ? ` (${a.errorMessage})` : ''}
                                </div>
                              ))
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
