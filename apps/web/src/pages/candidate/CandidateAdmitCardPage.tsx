import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { ApiError, apiRequest, downloadPdf } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type AdmitCardDetails = {
  admitCardId: string
  allocationId: string
  version: number
  generationStatus: string
  pdfReady: boolean
  runId: string | null
  exam: { id: string; name: string; date: string }
  centre: { id: string; name: string; code: string; address: string }
  shift: { id: string; number: number; startTime: string; endTime: string }
  issuedAt: string
  generatedAt: string | null
  verificationToken?: string
}

export function CandidateAdmitCardPage() {
  const { session } = useAuth()
  const [candidateId, setCandidateId] = useState(session?.user.candidateId ?? '')
  const [card, setCard] = useState<AdmitCardDetails | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadCard = useCallback(async (id: string) => {
    if (!id.trim()) return
    setLoading(true)
    setError('')
    try {
      const data = await apiRequest<AdmitCardDetails>(
        'allocation',
        `/api/admit-cards/${encodeURIComponent(id.trim())}`,
      )
      setCard(data)
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 404) {
        setCard(null)
      } else {
        setError(err instanceof Error ? err.message : 'Unable to fetch admit card.')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session?.user.candidateId) {
      setCandidateId(session.user.candidateId)
      void loadCard(session.user.candidateId)
    }
  }, [session?.user.candidateId, loadCard])

  // Poll briefly while AdmitCardWorker finishes PDF generation
  useEffect(() => {
    if (!card || card.generationStatus !== 'pending' || !candidateId.trim()) {
      return
    }
    const timer = setTimeout(() => {
      void loadCard(candidateId)
    }, 1500)
    return () => clearTimeout(timer)
  }, [card, candidateId, loadCard])

  async function requestCard() {
    if (!candidateId.trim()) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const issued = await apiRequest<AdmitCardDetails>(
        'allocation',
        `/api/admit-cards/${encodeURIComponent(candidateId.trim())}`,
        { method: 'POST', body: { priority: true } },
      )
      setCard(issued)
      setMessage('Admit card queued on priority pipeline; AdmitCardWorker is generating your PDF.')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not issue admit card.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDownload() {
    if (!candidateId.trim()) return
    setBusy(true)
    setError('')
    try {
      await downloadPdf(
        'allocation',
        `/api/admit-cards/${encodeURIComponent(candidateId.trim())}/pdf`,
        `admit-card-${candidateId.trim()}.pdf`,
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PDF download failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 6"
        title="Admit-Card View & PDF Download"
        description="Issue your official e-Admit Card via AdmitCardWorker, check readiness, and download the QR-embedded PDF."
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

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
            className="secondary-btn"
            disabled={loading}
            onClick={() => void loadCard(candidateId)}
          >
            {loading ? 'Loading…' : 'Load Admit Card'}
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={busy || !candidateId.trim()}
            onClick={() => void requestCard()}
          >
            Issue / Generate Admit Card
          </button>
        </div>
      </section>

      {card ? (
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>{card.exam.name}</h2>
              <p>
                Admit Card v{card.version} · Issued {new Date(card.issuedAt).toLocaleString()}
              </p>
            </div>
            <StatusPill status={card.generationStatus} />
          </div>

          <div className="kv-grid mb-16">
            <div>
              <span className="kv-label">Exam Date</span>
              <strong>{card.exam.date}</strong>
            </div>
            <div>
              <span className="kv-label">Centre</span>
              <strong>
                {card.centre.name} ({card.centre.code})
              </strong>
              <div className="muted-text small-text">{card.centre.address}</div>
            </div>
            <div>
              <span className="kv-label">Shift &amp; Timing</span>
              <strong>
                Shift {card.shift.number} ({card.shift.startTime} – {card.shift.endTime})
              </strong>
            </div>
            <div>
              <span className="kv-label">QR Verification Token</span>
              <code>{card.verificationToken ?? '—'}</code>
            </div>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="primary-btn"
              disabled={busy || !card.pdfReady}
              onClick={() => void handleDownload()}
            >
              {card.pdfReady ? 'Download Official PDF ↓' : `PDF Status: ${card.generationStatus}…`}
            </button>
            {card.verificationToken && (
              <Link
                className="secondary-btn"
                to={`/verify?token=${encodeURIComponent(card.verificationToken)}`}
              >
                Verify QR Token →
              </Link>
            )}
          </div>
        </section>
      ) : (
        <AlertBox kind="info">
          No active admit card found yet. Click <strong>Issue / Generate Admit Card</strong>{' '}
          once your seat allocation is complete.
        </AlertBox>
      )}
    </div>
  )
}
