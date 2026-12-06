import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type ScoringResultRow = {
  id: string
  scannedSheetId: string
  candidateId: string
  answerKeyVersion: number
  correctCount: number
  wrongCount: number
  blankCount: number
  droppedCount: number
  rawMarks: number
  traceId: string
  createdAt: string
}

export function ScoringPage() {
  const [results, setResults] = useState<ScoringResultRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadResults = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiRequest<{ results: ScoringResultRow[] }>(
        'scanning',
        '/api/scans/results',
      )
      setResults(res.results)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load scoring results.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadResults()
  }, [loadResults])

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 8"
        title="Scoring Status"
        description="Traceable raw marks per scanned sheet and answer-key version (+1 correct, -0.25 wrong, +1 dropped, 0 blank)."
        right={
          <button type="button" className="primary-btn" onClick={() => void loadResults()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        }
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <section className="panel card-pad">
        {results.length === 0 ? (
          <p className="muted-text">No raw scoring results recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Candidate UUID</th>
                  <th>Sheet ID</th>
                  <th>Key Ver</th>
                  <th>Raw Marks</th>
                  <th>✓ / ✗ / Blank / Drop</th>
                  <th>Trace ID</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <code>{r.candidateId}</code>
                    </td>
                    <td>
                      <code>{r.scannedSheetId.slice(0, 8)}…</code>
                    </td>
                    <td>v{r.answerKeyVersion}</td>
                    <td>
                      <strong>{r.rawMarks}</strong>
                    </td>
                    <td>
                      {r.correctCount} / {r.wrongCount} / {r.blankCount} / {r.droppedCount}
                    </td>
                    <td>
                      <code>{r.traceId.slice(0, 8)}…</code>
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
