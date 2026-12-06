import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type PublishedResult = {
  resultId: string
  candidateId: string
  examId: string
  revisionNumber: number
  reason: string
  normalizedMarks: number
  meritRank: number
  answerKeyVersion: number
  normalizationVersion: number
  rawMarks: number
  correctCount: number
  wrongCount: number
  blankCount: number
  droppedCount: number
  publishedAt: string
}

type RawScore = {
  id: string
  scannedSheetId: string
  answerKeyVersion: number
  correctCount: number
  wrongCount: number
  blankCount: number
  droppedCount: number
  rawMarks: number
  createdAt: string
}

type NotificationRecord = {
  notificationId: string
  channel: string
  status: string
  attempts: number
  failureReason: string | null
  updatedAt: string
}

export function CandidateResultsPage() {
  const { session } = useAuth()
  const [candidateId, setCandidateId] = useState(session?.user.candidateId ?? '')
  const [results, setResults] = useState<PublishedResult[]>([])
  const [rawScores, setRawScores] = useState<RawScore[]>([])
  const [notifications, setNotifications] = useState<NotificationRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadAll = useCallback(async (id: string) => {
    const trimmed = id.trim()
    if (!trimmed) return
    setLoading(true)
    setError('')
    try {
      const [pubRes, rawRes, notifRes] = await Promise.all([
        apiRequest<{ results: PublishedResult[] }>(
          'result',
          `/api/results/candidates/${encodeURIComponent(trimmed)}`,
        ),
        apiRequest<{ results: RawScore[] }>(
          'scanning',
          `/api/scans/results/${encodeURIComponent(trimmed)}`,
        ),
        apiRequest<{ notifications: NotificationRecord[] }>(
          'result',
          `/api/notifications/candidates/${encodeURIComponent(trimmed)}`,
        ),
      ])
      setResults(pubRes.results)
      setRawScores(rawRes.results)
      setNotifications(notifRes.notifications)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to fetch candidate results.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session?.user.candidateId) {
      setCandidateId(session.user.candidateId)
      void loadAll(session.user.candidateId)
    }
  }, [session?.user.candidateId, loadAll])

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 8"
        title="Candidate Result Lookup"
        description="View your published normalized marks, merit rank, raw scoring history, and notification delivery status."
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
            onClick={() => void loadAll(candidateId)}
          >
            {loading ? 'Loading…' : 'Lookup Results'}
          </button>
        </div>
      </section>

      <div className="stack-gap">
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Published Results</h2>
              <p>Latest published revision per exam</p>
            </div>
          </div>
          {results.length === 0 ? (
            <p className="muted-text">No published results available for this candidate yet.</p>
          ) : (
            results.map((r) => (
              <div className="sub-card" key={r.resultId}>
                <div className="row-between mb-12">
                  <strong>
                    Revision #{r.revisionNumber} — {r.reason}
                  </strong>
                  <StatusPill status="published" />
                </div>
                <div className="kv-grid">
                  <div>
                    <span className="kv-label">Merit Rank</span>
                    <strong>#{r.meritRank}</strong>
                  </div>
                  <div>
                    <span className="kv-label">Normalized Marks</span>
                    <strong>{r.normalizedMarks}</strong>
                  </div>
                  <div>
                    <span className="kv-label">Raw Marks</span>
                    <span>
                      {r.rawMarks} ({r.correctCount}✓ / {r.wrongCount}✗ / {r.blankCount} blank /{' '}
                      {r.droppedCount} dropped)
                    </span>
                  </div>
                  <div>
                    <span className="kv-label">Traceability Versions</span>
                    <span>
                      Key v{r.answerKeyVersion} · Norm v{r.normalizationVersion}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </section>

        <div className="content-grid">
          <section className="panel card-pad">
            <div className="panel-heading">
              <div>
                <h2>Raw Scoring History</h2>
                <p>Per answer-key version from scanning-scoring</p>
              </div>
            </div>
            {rawScores.length === 0 ? (
              <p className="muted-text">No raw scores recorded yet.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Key Ver</th>
                    <th>Raw Marks</th>
                    <th>✓ / ✗ / Blank / Drop</th>
                  </tr>
                </thead>
                <tbody>
                  {rawScores.map((s) => (
                    <tr key={s.id}>
                      <td>v{s.answerKeyVersion}</td>
                      <td>
                        <strong>{s.rawMarks}</strong>
                      </td>
                      <td>
                        {s.correctCount} / {s.wrongCount} / {s.blankCount} / {s.droppedCount}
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
                <h2>Result Notifications</h2>
                <p>SMS &amp; WhatsApp simulator delivery status</p>
              </div>
            </div>
            {notifications.length === 0 ? (
              <p className="muted-text">No notifications queued yet.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th>Status</th>
                    <th>Attempts</th>
                  </tr>
                </thead>
                <tbody>
                  {notifications.map((n) => (
                    <tr key={n.notificationId}>
                      <td>{n.channel.toUpperCase()}</td>
                      <td>
                        <StatusPill status={n.status} />
                      </td>
                      <td>{n.attempts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
