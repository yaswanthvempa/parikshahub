import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { ApiError, apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type ApplicantDetail = {
  id: number
  candidateId: string
  applicationId: string
  fullName: string
  email: string
  mobile: string
  dateOfBirth: string
  accessibilityNeeds: string
  districtPreferences: Array<{ districtId: string; rank: number }> | null
  createdAt: string
  paymentStatus: string | null
  amountInRupees: number | null
  hasFullFeeWaiver: boolean | null
}

type ProjectionDetail = {
  candidateId: string
  applicationId: string
  status: string
  paymentConfirmed: boolean
  accessibilityNeeds: string
  preferences: Array<{ districtId: string; rank: number }>
  applicationTime: string
}

export function CandidateApplicationPage() {
  const { session } = useAuth()
  const [applicantId, setApplicantId] = useState(
    session?.user.applicantId ? String(session.user.applicantId) : '',
  )
  const [applicant, setApplicant] = useState<ApplicantDetail | null>(null)
  const [projection, setProjection] = useState<ProjectionDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadStatus = useCallback(async (idNum: number) => {
    if (!Number.isInteger(idNum) || idNum <= 0) return
    setLoading(true)
    setError('')
    try {
      const appData = await apiRequest<ApplicantDetail>(
        'application',
        `/api/applicants/${idNum}`,
      )
      setApplicant(appData)
      try {
        const projRes = await apiRequest<{ projection: ProjectionDetail }>(
          'allocation',
          `/api/allocations/candidates/${appData.candidateId}/projection`,
        )
        setProjection(projRes.projection)
      } catch (projErr: unknown) {
        if (projErr instanceof ApiError && projErr.status === 404) {
          setProjection(null)
        } else {
          throw projErr
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load application status.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session?.user.applicantId) {
      setApplicantId(String(session.user.applicantId))
      void loadStatus(session.user.applicantId)
    }
  }, [session?.user.applicantId, loadStatus])

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 3"
        title="Application Status"
        description="Inspect your application-fee record alongside the RabbitMQ-synced candidate projection in the allocation service."
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}

      <section className="panel card-pad mb-16">
        <div className="row-wrap">
          <label className="field-label inline-field">
            Applicant ID
            <input
              value={applicantId}
              onChange={(e) => setApplicantId(e.target.value)}
              placeholder="Applicant ID"
            />
          </label>
          <button
            type="button"
            className="primary-btn"
            disabled={loading}
            onClick={() => void loadStatus(Number(applicantId))}
          >
            {loading ? 'Refreshing…' : 'Refresh Status'}
          </button>
        </div>
      </section>

      {applicant && (
        <div className="content-grid">
          <section className="panel card-pad">
            <div className="panel-heading">
              <div>
                <h2>Application Service Record</h2>
                <p>Source of truth in application_db</p>
              </div>
              <StatusPill status={applicant.paymentStatus ?? 'unpaid'} />
            </div>
            <div className="kv-grid">
              <div>
                <span className="kv-label">Full Name</span>
                <strong>{applicant.fullName}</strong>
              </div>
              <div>
                <span className="kv-label">Email</span>
                <span>{applicant.email}</span>
              </div>
              <div>
                <span className="kv-label">Date of Birth</span>
                <span>{applicant.dateOfBirth}</span>
              </div>
              <div>
                <span className="kv-label">Accessibility</span>
                <span>{applicant.accessibilityNeeds}</span>
              </div>
              <div>
                <span className="kv-label">Candidate UUID</span>
                <code>{applicant.candidateId}</code>
              </div>
              <div>
                <span className="kv-label">Payment</span>
                <span>
                  {applicant.paymentStatus
                    ? `${applicant.paymentStatus} (₹${applicant.amountInRupees ?? 0})`
                    : 'Not initiated'}
                </span>
              </div>
            </div>
          </section>

          <section className="panel card-pad">
            <div className="panel-heading">
              <div>
                <h2>Allocation Eligibility Projection</h2>
                <p>Synced asynchronously via RabbitMQ outbox/inbox</p>
              </div>
              <StatusPill status={projection ? projection.status : 'not_synced'} />
            </div>
            {projection ? (
              <div className="kv-grid">
                <div>
                  <span className="kv-label">Projection Status</span>
                  <strong>{projection.status}</strong>
                </div>
                <div>
                  <span className="kv-label">Payment Confirmed</span>
                  <span>{projection.paymentConfirmed ? 'Yes' : 'No'}</span>
                </div>
                <div>
                  <span className="kv-label">Preferences Count</span>
                  <span>{projection.preferences.length} districts</span>
                </div>
                <div>
                  <span className="kv-label">Application Timestamp</span>
                  <span>{new Date(projection.applicationTime).toLocaleString()}</span>
                </div>
              </div>
            ) : (
              <AlertBox kind="info">
                No projection exists yet in allocation_db. Once preferences are submitted
                or payment is confirmed, the outbox publisher &amp; allocation worker sync
                your projection here.
              </AlertBox>
            )}
            <div className="btn-row mt-16">
              <Link className="secondary-btn" to="/candidate/preferences">
                Manage District Preferences
              </Link>
              <Link className="primary-btn" to="/candidate/allocation">
                Check Seat Allocation →
              </Link>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
