import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type RevisionSummary = {
  revisionId: string
  examId: string
  revisionNumber: number
  reason: string
  status: string
  normalizationVersion: number
  expectedCandidates: number
  scoredCandidates: number
  pendingCandidates: number
  overallMean: number | null
  overallStandardDeviation: number | null
  publishedAt: string | null
}

export function RevisionsPage() {
  const [revisions, setRevisions] = useState<RevisionSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadRevisions = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiRequest<{ revisions: RevisionSummary[] }>(
        'result',
        '/api/result-revisions',
      )
      setRevisions(res.revisions)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load revisions.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadRevisions()
  }, [loadRevisions])

  async function handlePublish(revisionId: string) {
    setBusyId(revisionId)
    setError('')
    setMessage('')
    try {
      const res = await apiRequest<{ revisionNumber: number; candidateCount: number }>(
        'result',
        `/api/result-revisions/${revisionId}/publish`,
        { method: 'POST', body: {} },
      )
      setMessage(
        `Published Revision #${res.revisionNumber} (${res.candidateCount} candidates) and queued result.published notification event.`,
      )
      await loadRevisions()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Publication failed.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 10"
        title="Result Publication"
        description="Monitor revision readiness, enforce all-sheets-scored publication gates, and publish immutable result revisions."
        right={
          <div className="btn-row">
            <Link className="secondary-btn" to="/admin/revisions/new">
              + New Revision
            </Link>
            <button type="button" className="primary-btn" onClick={() => void loadRevisions()} disabled={loading}>
              Refresh
            </button>
          </div>
        }
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <div className="stack-gap">
        {revisions.length === 0 ? (
          <section className="panel card-pad">
            <p className="muted-text">No result revisions created yet.</p>
          </section>
        ) : (
          revisions.map((r) => (
            <section className="panel card-pad" key={r.revisionId}>
              <div className="panel-heading">
                <div>
                  <h2>
                    Revision #{r.revisionNumber} — {r.reason}
                  </h2>
                  <p>
                    Exam <code>{r.examId}</code> · Norm v{r.normalizationVersion}
                  </p>
                </div>
                <StatusPill status={r.status} />
              </div>

              <div className="kv-grid mb-12">
                <div>
                  <span className="kv-label">Scored / Expected</span>
                  <strong>
                    {r.scoredCandidates} / {r.expectedCandidates} (Pending: {r.pendingCandidates})
                  </strong>
                </div>
                <div>
                  <span className="kv-label">Overall Mean / StdDev</span>
                  <span>
                    {r.overallMean ?? '—'} / {r.overallStandardDeviation ?? '—'}
                  </span>
                </div>
                <div>
                  <span className="kv-label">Published At</span>
                  <span>
                    {r.publishedAt ? new Date(r.publishedAt).toLocaleString() : 'Unpublished'}
                  </span>
                </div>
              </div>

              <div className="btn-row">
                {r.status !== 'published' && (
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={busyId === r.revisionId}
                    onClick={() => void handlePublish(r.revisionId)}
                  >
                    {busyId === r.revisionId ? 'Publishing…' : 'Publish Revision →'}
                  </button>
                )}
                {r.status === 'published' && (
                  <Link className="secondary-btn" to="/candidate/merit-list">
                    View Merit List →
                  </Link>
                )}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  )
}
