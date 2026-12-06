import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type PaymentRow = {
  id: number
  applicantId: number
  candidateId: string
  applicantName: string
  email: string
  amountInRupees: number
  status: string
  gatewayPaymentReference: string | null
  hasFullFeeWaiver: boolean
  paidAt: string | null
}

export function PaymentsPage() {
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [filter, setFilter] = useState<'all' | 'pending' | 'paid'>('all')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadPayments = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiRequest<{ payments: PaymentRow[] }>('application', '/api/payments')
      setPayments(res.payments)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load payments.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadPayments()
  }, [loadPayments])

  async function triggerCallback(applicantId: number, ref?: string | null) {
    setError('')
    setMessage('')
    try {
      const res = await apiRequest<{ message: string }>('application', '/api/payments/callback', {
        method: 'POST',
        body: {
          applicantId,
          gatewayPaymentReference: ref ?? `ADMIN-SIM-${applicantId}-${Date.now()}`,
        },
      })
      setMessage(`Applicant #${applicantId}: ${res.message}`)
      await loadPayments()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Callback failed.')
    }
  }

  const visible = payments.filter((p) => (filter === 'all' ? true : p.status === filter))

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 3"
        title="Payment Management"
        description="Inspect applicant fee payments, waivers, gateway references, and simulate callback reconciliation."
        right={
          <button type="button" className="primary-btn" onClick={() => void loadPayments()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        }
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <section className="panel card-pad">
        <div className="btn-row mb-12">
          {(['all', 'pending', 'paid'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              className={filter === tab ? 'primary-btn' : 'secondary-btn'}
              onClick={() => setFilter(tab)}
            >
              {tab.toUpperCase()}
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <p className="muted-text">No payment records match the filter.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Applicant</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Gateway Ref</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>#{p.applicantId} {p.applicantName}</strong>
                      <div className="muted-text small-text">{p.email}</div>
                    </td>
                    <td>₹{p.amountInRupees} {p.hasFullFeeWaiver ? '(Waiver)' : ''}</td>
                    <td>
                      <StatusPill status={p.status} />
                    </td>
                    <td>
                      <code>{p.gatewayPaymentReference ?? '—'}</code>
                    </td>
                    <td>
                      {p.status === 'pending' ? (
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => void triggerCallback(p.applicantId)}
                        >
                          Confirm Callback
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() =>
                            void triggerCallback(p.applicantId, p.gatewayPaymentReference)
                          }
                        >
                          Replay Duplicate
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
