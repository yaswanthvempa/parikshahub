import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { ApiError, apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type AllocationData = {
  id: string
  candidateId: string
  allocationRunId: string
  centreId: string
  centreName: string
  centreCode: string
  centreAddress?: string
  districtId: string
  districtName?: string
  shiftId: string
  shiftNumber: number
  startTime?: string
  endTime?: string
  allocatedAt: string
}

export function CandidateAllocationPage() {
  const { session } = useAuth()
  const [candidateId, setCandidateId] = useState(session?.user.candidateId ?? '')
  const [allocation, setAllocation] = useState<AllocationData | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadAllocation = useCallback(async (id: string) => {
    if (!id.trim()) return
    setLoading(true)
    setError('')
    setNotFound(false)
    try {
      const res = await apiRequest<{ allocation: AllocationData }>(
        'allocation',
        `/api/allocations/${encodeURIComponent(id.trim())}`,
      )
      setAllocation(res.allocation)
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 404) {
        setAllocation(null)
        setNotFound(true)
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load allocation.')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session?.user.candidateId) {
      setCandidateId(session.user.candidateId)
      void loadAllocation(session.user.candidateId)
    }
  }, [session?.user.candidateId, loadAllocation])

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 5"
        title="Allocation Status"
        description="View your deterministic examination centre, district, and shift assignment."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <section className="panel card-pad mb-16">
        <div className="row-wrap">
          <label className="field-label inline-field">
            Candidate UUID
            <input
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
              placeholder="Candidate UUID"
            />
          </label>
          <button
            type="button"
            className="primary-btn"
            disabled={loading}
            onClick={() => void loadAllocation(candidateId)}
          >
            {loading ? 'Checking…' : 'Check Allocation'}
          </button>
        </div>
      </section>

      {allocation && (
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>{allocation.centreName}</h2>
              <p>Centre Code: {allocation.centreCode}</p>
            </div>
            <StatusPill status="allocated" />
          </div>
          <div className="kv-grid">
            <div>
              <span className="kv-label">District</span>
              <strong>{allocation.districtName ?? allocation.districtId}</strong>
            </div>
            <div>
              <span className="kv-label">Address</span>
              <span>{allocation.centreAddress ?? '—'}</span>
            </div>
            <div>
              <span className="kv-label">Shift</span>
              <strong>
                Shift {allocation.shiftNumber}
                {allocation.startTime ? ` (${allocation.startTime} – ${allocation.endTime})` : ''}
              </strong>
            </div>
            <div>
              <span className="kv-label">Allocation ID</span>
              <code>{allocation.id}</code>
            </div>
            <div>
              <span className="kv-label">Allocation Run ID</span>
              <code>{allocation.allocationRunId}</code>
            </div>
            <div>
              <span className="kv-label">Allocated At</span>
              <span>{new Date(allocation.allocatedAt).toLocaleString()}</span>
            </div>
          </div>
          <div className="btn-row mt-16">
            <Link className="primary-btn" to="/candidate/admit-card">
              Proceed to Admit Card →
            </Link>
          </div>
        </section>
      )}

      {notFound && !loading && (
        <AlertBox kind="info">
          No current seat allocation exists for this candidate yet. Ensure payment is
          confirmed and the Board Admin has executed an allocation run.
        </AlertBox>
      )}
    </div>
  )
}
