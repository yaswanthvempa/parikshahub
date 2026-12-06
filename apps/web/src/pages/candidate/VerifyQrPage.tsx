import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type VerifyResponse = {
  verified: boolean
  admitCard?: {
    admitCardId: string
    allocationId: string
    version: number
    exam: { name: string; date: string }
    centre: { name: string; code: string; address: string }
    shift: { number: number; startTime: string; endTime: string }
    issuedAt: string
  }
  error?: string
}

export function VerifyQrPage() {
  const [searchParams] = useSearchParams()
  const [token, setToken] = useState(searchParams.get('token') ?? '')
  const [result, setResult] = useState<VerifyResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const verify = useCallback(async (tok: string) => {
    const trimmed = tok.trim()
    if (!trimmed) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const data = await apiRequest<VerifyResponse>(
        'allocation',
        `/api/admit-cards/verify/${encodeURIComponent(trimmed)}`,
        { token: null },
      )
      setResult(data)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'QR verification failed.')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    const initial = searchParams.get('token')
    if (initial) {
      setToken(initial)
      void verify(initial)
    }
  }, [searchParams, verify])

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void verify(token)
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIT CARD GATE CHECK · STEP 7"
        title="QR Verification"
        description="Verify an admit card QR verification token. Replaced or withdrawn cards are rejected automatically."
      />

      <form className="panel card-pad mb-16" onSubmit={handleSubmit}>
        <div className="row-wrap">
          <label className="field-label inline-field-wide">
            QR Verification Token (43-char base64url)
            <input
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste QR verification token from admit card"
              required
            />
          </label>
          <button className="primary-btn" type="submit" disabled={busy}>
            {busy ? 'Verifying…' : 'Verify Token'}
          </button>
        </div>
      </form>

      {error && (
        <AlertBox kind="error">
          <strong>VERIFICATION FAILED:</strong> {error}
        </AlertBox>
      )}

      {result?.verified && result.admitCard && (
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Valid &amp; Active Admit Card</h2>
              <p>Card ID: {result.admitCard.admitCardId}</p>
            </div>
            <StatusPill status="verified" />
          </div>
          <div className="kv-grid">
            <div>
              <span className="kv-label">Exam</span>
              <strong>
                {result.admitCard.exam.name} ({result.admitCard.exam.date})
              </strong>
            </div>
            <div>
              <span className="kv-label">Centre</span>
              <strong>
                {result.admitCard.centre.name} ({result.admitCard.centre.code})
              </strong>
              <div className="muted-text small-text">{result.admitCard.centre.address}</div>
            </div>
            <div>
              <span className="kv-label">Shift</span>
              <span>
                Shift {result.admitCard.shift.number} ({result.admitCard.shift.startTime} –{' '}
                {result.admitCard.shift.endTime})
              </span>
            </div>
            <div>
              <span className="kv-label">Card Version</span>
              <span>v{result.admitCard.version}</span>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
