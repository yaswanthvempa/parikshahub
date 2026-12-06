import { useEffect, useState, type FormEvent } from 'react'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type MeritRow = {
  resultId: string
  candidateId: string
  revisionNumber: number
  reason: string
  meritRank: number
  normalizedMarks: number
  rawMarks: number
  wrongCount: number
  answerKeyVersion: number
  normalizationVersion: number
}

export function MeritListPage() {
  const [examId, setExamId] = useState('')
  const [revisionNumber, setRevisionNumber] = useState('1')
  const [exams, setExams] = useState<Array<{ id: string; name: string }>>([])
  const [rows, setRows] = useState<MeritRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    apiRequest<{ exams: Array<{ id: string; name: string }> }>(
      'allocation',
      '/api/allocations/reference',
      { token: null },
    )
      .then((res) => {
        setExams(res.exams)
        if (res.exams[0]) setExamId(res.exams[0].id)
      })
      .catch(() => undefined)
  }, [])

  async function handleFetch(event: FormEvent) {
    event.preventDefault()
    if (!examId.trim()) return
    setLoading(true)
    setError('')
    setRows([])
    try {
      const res = await apiRequest<{ results: MeritRow[] }>(
        'result',
        `/api/results/exams/${encodeURIComponent(examId.trim())}/revisions/${encodeURIComponent(revisionNumber)}/merit-list`,
        { token: null },
      )
      setRows(res.results)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to fetch merit list.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 9"
        title="Merit List"
        description="Browse published exam merit lists ordered by normalized marks, fewer wrong answers, and earlier date of birth."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <form className="panel card-pad mb-16" onSubmit={(e) => void handleFetch(e)}>
        <div className="row-wrap">
          <label className="field-label inline-field">
            Exam UUID
            <input
              value={examId}
              onChange={(e) => setExamId(e.target.value)}
              placeholder="Exam UUID"
              list="exam-ids"
              required
            />
            <datalist id="exam-ids">
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name}
                </option>
              ))}
            </datalist>
          </label>
          <label className="field-label inline-field-sm">
            Revision #
            <input
              type="number"
              min={1}
              value={revisionNumber}
              onChange={(e) => setRevisionNumber(e.target.value)}
              required
            />
          </label>
          <button className="primary-btn" type="submit" disabled={loading}>
            {loading ? 'Loading…' : 'Load Merit List'}
          </button>
        </div>
      </form>

      <section className="panel card-pad">
        {rows.length === 0 ? (
          <p className="muted-text">Enter an Exam UUID and Revision # to view the published merit list.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Candidate UUID</th>
                  <th>Normalized</th>
                  <th>Raw</th>
                  <th>Wrong</th>
                  <th>Key / Norm Ver</th>
                  <th>Revision Reason</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.resultId}>
                    <td>
                      <strong>#{r.meritRank}</strong>
                    </td>
                    <td>
                      <code>{r.candidateId}</code>
                    </td>
                    <td>
                      <strong>{r.normalizedMarks}</strong>
                    </td>
                    <td>{r.rawMarks}</td>
                    <td>{r.wrongCount}</td>
                    <td>
                      v{r.answerKeyVersion} / v{r.normalizationVersion}
                    </td>
                    <td>{r.reason}</td>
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
