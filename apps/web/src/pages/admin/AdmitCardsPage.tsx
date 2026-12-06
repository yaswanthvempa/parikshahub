import { useCallback, useEffect, useState } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type AdmitCardRun = {
  id: string
  examId: string
  runType: string
  status: string
  totalCards: number
  generatedCards: number
  failedCards: number
  createdAt: string
  completedAt: string | null
}

type AdmitCardItem = {
  admitCardId: string
  candidateId: string
  centreCode: string
  shiftNumber: number
  version: number
  generationStatus: string
  isCurrent: boolean
  verificationToken: string
  issuedAt: string
}

export function AdmitCardsPage() {
  const [runs, setRuns] = useState<AdmitCardRun[]>([])
  const [cards, setCards] = useState<AdmitCardItem[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadData = useCallback(async () => {
    setError('')
    try {
      const [runsRes, cardsRes] = await Promise.all([
        apiRequest<{ runs: AdmitCardRun[] }>('allocation', '/api/admit-cards/runs'),
        apiRequest<{ admitCards: AdmitCardItem[] }>('allocation', '/api/admit-cards/list'),
      ])
      setRuns(runsRes.runs)
      setCards(cardsRes.admitCards)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load admit cards.')
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  async function startRun(priority: boolean) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const run = await apiRequest<AdmitCardRun>('allocation', '/api/admit-cards/runs', {
        method: 'POST',
        body: { priority },
      })
      setMessage(`Started ${run.runType} admit-card run ${run.id} (${run.totalCards} cards).`)
      await loadData()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not start admit-card run.')
    } finally {
      setBusy(false)
    }
  }

  async function reissuePriority(candidateId: string) {
    setBusy(true)
    setError('')
    try {
      await apiRequest('allocation', `/api/admit-cards/${candidateId}`, {
        method: 'POST',
        body: { priority: true, forceReissue: true },
      })
      setMessage(`Priority reissue queued for ${candidateId}.`)
      await loadData()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reissue failed.')
    } finally {
      setBusy(false)
    }
  }

  async function withdrawCard(candidateId: string) {
    setBusy(true)
    setError('')
    try {
      await apiRequest('allocation', `/api/admit-cards/${candidateId}/withdraw`, {
        method: 'POST',
        body: {},
      })
      setMessage(`Admit card withdrawn for ${candidateId}; QR verification will now reject it.`)
      await loadData()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Withdrawal failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 5"
        title="Admit-Card Generation Status"
        description="Trigger bulk or priority AdmitCardWorker PDF runs, monitor generation progress, reissue, or withdraw cards."
        right={
          <div className="btn-row">
            <button type="button" className="secondary-btn" onClick={() => void loadData()}>
              Refresh
            </button>
            <button type="button" className="primary-btn" disabled={busy} onClick={() => void startRun(false)}>
              Start Bulk PDF Run
            </button>
          </div>
        }
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <section className="panel card-pad mb-16">
        <div className="panel-heading">
          <div>
            <h2>Admit-Card Runs</h2>
            <p>Bulk &amp; Priority queue progress</p>
          </div>
        </div>
        {runs.length === 0 ? (
          <p className="muted-text">No admit-card runs started yet.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Run ID</th>
                <th>Type</th>
                <th>Status</th>
                <th>Generated / Failed / Total</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <code>{r.id}</code>
                  </td>
                  <td>{r.runType}</td>
                  <td>
                    <StatusPill status={r.status} />
                  </td>
                  <td>
                    {r.generatedCards} / {r.failedCards} / {r.totalCards}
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
            <h2>Issued Admit Cards</h2>
            <p>Active, replaced, and withdrawn card history</p>
          </div>
        </div>
        {cards.length === 0 ? (
          <p className="muted-text">No admit cards issued yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Candidate UUID</th>
                  <th>Centre / Shift</th>
                  <th>Ver</th>
                  <th>PDF Status</th>
                  <th>Current</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((c) => (
                  <tr key={c.admitCardId}>
                    <td>
                      <code>{c.candidateId}</code>
                    </td>
                    <td>
                      {c.centreCode} · S{c.shiftNumber}
                    </td>
                    <td>v{c.version}</td>
                    <td>
                      <StatusPill status={c.generationStatus} />
                    </td>
                    <td>{c.isCurrent ? 'Yes' : 'No'}</td>
                    <td className="btn-row">
                      {c.isCurrent && (
                        <>
                          <button
                            type="button"
                            className="secondary-btn"
                            disabled={busy}
                            onClick={() => void reissuePriority(c.candidateId)}
                          >
                            Priority Reissue
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy}
                            onClick={() => void withdrawCard(c.candidateId)}
                          >
                            Withdraw
                          </button>
                        </>
                      )}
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
