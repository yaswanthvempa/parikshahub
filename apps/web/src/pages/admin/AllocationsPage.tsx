import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type RefResponse = {
  exams: Array<{ id: string; name: string; examDate: string }>
  shifts: Array<{ id: string; examId: string; shiftNumber: number; startTime: string; endTime: string }>
  centres: Array<{
    id: string
    code: string
    name: string
    districtName: string
    groundFloorAvailable: boolean
    scribeAvailable: boolean
  }>
  capacities: Array<{ centreId: string; shiftId: string; seatCount: number; allocatedCount: number }>
}

type RunSummary = {
  runId: string
  examId: string
  status: string
  totalCandidates: number
  allocatedCandidates: number
  unallocatedCandidates: number
  createdAt: string
  completedAt: string | null
}

export function AllocationsPage() {
  const [ref, setRef] = useState<RefResponse | null>(null)
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [examId, setExamId] = useState('')
  const [runId, setRunId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadAll = useCallback(async () => {
    setError('')
    try {
      const [refData, runsRes] = await Promise.all([
        apiRequest<RefResponse>('allocation', '/api/allocations/reference'),
        apiRequest<{ runs: RunSummary[] }>('allocation', '/api/allocations/runs'),
      ])
      setRef(refData)
      setRuns(runsRes.runs)
      if (!examId && refData.exams[0]) {
        setExamId(refData.exams[0].id)
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load allocation state.')
    }
  }, [examId])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function handleRun(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const payload: Record<string, string> = {}
      if (examId.trim()) payload.examId = examId.trim()
      if (runId.trim()) payload.runId = runId.trim()
      const summary = await apiRequest<RunSummary>('allocation', '/api/allocations/run', {
        method: 'POST',
        body: payload,
      })
      setMessage(
        `Allocation run ${summary.runId} ${summary.status}: ${summary.allocatedCandidates}/${summary.totalCandidates} allocated.`,
      )
      await loadAll()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Allocation run failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 4"
        title="Allocation Execution & Status"
        description="Execute deterministic seat allocation across eligible candidate projections and inspect centre/shift capacities."
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <form className="panel card-pad mb-16" onSubmit={(e) => void handleRun(e)}>
        <div className="panel-heading">
          <div>
            <h2>Execute Allocation Run</h2>
            <p>Leave Run UUID blank for a new run, or supply an existing Run UUID for an idempotent rerun check.</p>
          </div>
        </div>
        <div className="row-wrap">
          <label className="field-label inline-field">
            Exam
            <select value={examId} onChange={(e) => setExamId(e.target.value)}>
              <option value="">Auto-detect single exam</option>
              {ref?.exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label inline-field">
            Optional Run UUID (for idempotent rerun)
            <input
              value={runId}
              onChange={(e) => setRunId(e.target.value)}
              placeholder="Optional UUID"
            />
          </label>
          <button className="primary-btn" type="submit" disabled={busy}>
            {busy ? 'Running…' : 'Run Seat Allocation →'}
          </button>
        </div>
      </form>

      <div className="content-grid">
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Allocation Runs</h2>
              <p>Deterministic history</p>
            </div>
          </div>
          {runs.length === 0 ? (
            <p className="muted-text">No allocation runs executed yet.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Run UUID</th>
                  <th>Status</th>
                  <th>Allocated / Total</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.runId}>
                    <td>
                      <code>{r.runId}</code>
                    </td>
                    <td>
                      <StatusPill status={r.status} />
                    </td>
                    <td>
                      {r.allocatedCandidates} / {r.totalCandidates}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Centre Capacities</h2>
              <p>Allocated vs total seats per centre</p>
            </div>
          </div>
          {!ref || ref.centres.length === 0 ? (
            <p className="muted-text">No centres found.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Centre</th>
                  <th>District</th>
                  <th>Features</th>
                  <th>Seats Used</th>
                </tr>
              </thead>
              <tbody>
                {ref.centres.map((c) => {
                  const caps = ref.capacities.filter((x) => x.centreId === c.id)
                  const used = caps.reduce((sum, x) => sum + x.allocatedCount, 0)
                  const total = caps.reduce((sum, x) => sum + x.seatCount, 0)
                  return (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.code}</strong> · {c.name}
                      </td>
                      <td>{c.districtName}</td>
                      <td className="small-text">
                        {c.groundFloorAvailable ? 'Ground ' : ''}
                        {c.scribeAvailable ? 'Scribe' : ''}
                        {!c.groundFloorAvailable && !c.scribeAvailable ? 'Standard' : ''}
                      </td>
                      <td>
                        <strong>
                          {used} / {total}
                        </strong>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  )
}
