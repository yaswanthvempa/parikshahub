import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type ApplicantRow = {
  id: number
  candidateId: string
  applicationId: string
  fullName: string
  email: string
  mobile: string
  dateOfBirth: string
  accessibilityNeeds: string
  paymentStatus: string | null
  amountInRupees: number | null
  hasFullFeeWaiver: boolean | null
  createdAt: string
}

type ProjectionRow = {
  candidateId: string
  status: string
  paymentConfirmed: boolean
}

export function ApplicantsPage() {
  const { isStaff } = useAuth()
  const [applicants, setApplicants] = useState<ApplicantRow[]>([])
  const [projections, setProjections] = useState<Map<string, ProjectionRow>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [appRes, projRes] = await Promise.all([
        apiRequest<{ applicants: ApplicantRow[] }>('application', '/api/applicants'),
        apiRequest<{ candidates: ProjectionRow[] }>('allocation', '/api/allocations/candidates'),
      ])
      setApplicants(appRes.applicants)
      setProjections(new Map(projRes.candidates.map((c) => [c.candidateId, c])))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load applicants.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  async function handleSeedDemo() {
    setError('')
    setMessage('')
    try {
      const res = await apiRequest<{ seeded: boolean; message: string }>(
        'allocation',
        '/api/allocations/seed-demo',
        { method: 'POST', body: {} },
      )
      setMessage(res.message)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not seed demo infrastructure.')
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 2"
        title="Applicant Management"
        description="View registered applicants, payment state, and RabbitMQ-synced allocation eligibility projections."
        right={
          <div className="btn-row">
            <button type="button" className="secondary-btn" onClick={() => void handleSeedDemo()}>
              Seed Demo Exam Infrastructure
            </button>
            <button type="button" className="primary-btn" onClick={() => void loadData()} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        }
      />

      {!isStaff && (
        <AlertBox kind="warning">
          Staff authentication required in secure mode. <Link to="/admin/login">Sign in here</Link>.
        </AlertBox>
      )}
      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <section className="panel card-pad">
        {applicants.length === 0 ? (
          <p className="muted-text">No applicants registered yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name &amp; Email</th>
                  <th>Candidate UUID</th>
                  <th>DOB / Access</th>
                  <th>Payment</th>
                  <th>Allocation Projection</th>
                </tr>
              </thead>
              <tbody>
                {applicants.map((a) => {
                  const proj = projections.get(a.candidateId)
                  return (
                    <tr key={a.id}>
                      <td>#{a.id}</td>
                      <td>
                        <strong>{a.fullName}</strong>
                        <div className="muted-text small-text">{a.email}</div>
                      </td>
                      <td>
                        <code>{a.candidateId}</code>
                      </td>
                      <td>
                        {a.dateOfBirth}
                        <div className="muted-text small-text">{a.accessibilityNeeds}</div>
                      </td>
                      <td>
                        <StatusPill status={a.paymentStatus ?? 'unpaid'} />
                        {a.amountInRupees !== null && (
                          <div className="muted-text small-text">₹{a.amountInRupees}</div>
                        )}
                      </td>
                      <td>
                        <StatusPill status={proj ? proj.status : 'pending_sync'} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
