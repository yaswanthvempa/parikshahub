import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type ReferenceData = {
  exams: Array<{ id: string; name: string; examDate: string; status: string }>
  shifts: Array<{ id: string; shiftNumber: number; startTime: string; endTime: string }>
  districts: Array<{ id: string; name: string }>
  centres: Array<{ id: string; code: string; name: string; districtName: string }>
}

export function CandidateHomePage() {
  const { session, isCandidate } = useAuth()
  const [refData, setRefData] = useState<ReferenceData | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    apiRequest<ReferenceData>('allocation', '/api/allocations/reference', { token: null })
      .then((data) => {
        if (active) setRefData(data)
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load exam catalog.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL"
        title="Welcome to ParikshaHub"
        description="Complete your recruitment examination registration, fee payment, centre allocation, admit card download, and result lookup."
        right={
          isCandidate ? (
            <StatusPill status="Signed In" />
          ) : (
            <Link className="primary-btn" to="/candidate/register">
              Register as Applicant →
            </Link>
          )
        }
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}

      {isCandidate && session?.user && (
        <section className="panel card-pad mb-16">
          <div className="panel-heading">
            <div>
              <h2>Active Candidate Session</h2>
              <p>Authenticated as {session.user.fullName ?? session.user.email}</p>
            </div>
            <StatusPill status="candidate" />
          </div>
          <div className="kv-grid">
            <div>
              <span className="kv-label">Applicant ID</span>
              <code>{session.user.applicantId ?? '—'}</code>
            </div>
            <div>
              <span className="kv-label">Candidate UUID</span>
              <code>{session.user.candidateId ?? '—'}</code>
            </div>
            <div>
              <span className="kv-label">Application UUID</span>
              <code>{session.user.applicationId ?? '—'}</code>
            </div>
            <div>
              <span className="kv-label">Email</span>
              <span>{session.user.email ?? '—'}</span>
            </div>
          </div>
        </section>
      )}

      <div className="stats-grid mb-16">
        <div className="panel stat-card">
          <span className="stat-label">Active Examinations</span>
          <strong className="stat-value">{loading ? '…' : (refData?.exams.length ?? 0)}</strong>
        </div>
        <div className="panel stat-card">
          <span className="stat-label">Exam Shifts</span>
          <strong className="stat-value">{loading ? '…' : (refData?.shifts.length ?? 0)}</strong>
        </div>
        <div className="panel stat-card">
          <span className="stat-label">Available Districts</span>
          <strong className="stat-value">{loading ? '…' : (refData?.districts.length ?? 0)}</strong>
        </div>
        <div className="panel stat-card">
          <span className="stat-label">Examination Centres</span>
          <strong className="stat-value">{loading ? '…' : (refData?.centres.length ?? 0)}</strong>
        </div>
      </div>

      <div className="content-grid">
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Candidate Journey</h2>
              <p>Step-by-step workflow backed by independent microservices</p>
            </div>
          </div>
          <ol className="step-list">
            <li>
              <Link to="/candidate/register">Register Application</Link> — Submit personal details, accessibility needs, and 3 ranked district preferences.
            </li>
            <li>
              <Link to="/candidate/payment">Pay ₹500 Fee or Claim Waiver</Link> — Gateway confirmation publishes an eligibility event via RabbitMQ outbox.
            </li>
            <li>
              <Link to="/candidate/application">Track Application & Projection</Link> — Confirm allocation service received your eligible projection.
            </li>
            <li>
              <Link to="/candidate/allocation">View Seat Allocation</Link> — Deterministic centre & shift assignment respecting capacity & accessibility.
            </li>
            <li>
              <Link to="/candidate/admit-card">Download Admit Card PDF</Link> — Generated asynchronously by AdmitCardWorker and stored in MinIO/Silo.
            </li>
            <li>
              <Link to="/candidate/results">Check Results & Merit List</Link> — View normalized marks, merit rank, revision history, and notifications.
            </li>
          </ol>
        </section>

        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Examination Schedule</h2>
              <p>Loaded live from Allocation service</p>
            </div>
          </div>
          {loading ? (
            <p className="muted-text">Loading examination catalog…</p>
          ) : !refData || refData.exams.length === 0 ? (
            <AlertBox kind="warning">
              No exam has been seeded yet. Ask a Board Admin to visit{' '}
              <Link to="/admin/applicants">Applicant Management</Link> and click{' '}
              <strong>Seed Demo Exam Infrastructure</strong>.
            </AlertBox>
          ) : (
            <div className="stack-gap">
              {refData.exams.map((exam) => (
                <div className="sub-card" key={exam.id}>
                  <div className="row-between">
                    <strong>{exam.name}</strong>
                    <StatusPill status={exam.status} />
                  </div>
                  <div className="muted-text small-text">
                    Date: {exam.examDate} · ID: <code>{exam.id}</code>
                  </div>
                </div>
              ))}
              <div className="muted-text small-text">
                <strong>Districts:</strong>{' '}
                {refData.districts.map((d) => d.name).join(', ') || 'None'}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
