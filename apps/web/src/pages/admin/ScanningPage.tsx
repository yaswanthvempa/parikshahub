import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type ScannedSheet = {
  sheetId: string
  candidateId: string
  allocationId: string
  shiftId: string
  answerKeyVersion: number
  uploadStatus: string
  processingAttempts: number
  uploadedAt: string
  processedAt: string | null
  traceId: string
}

function generateSampleAnswers(): string {
  const answers: Record<string, string | null> = {}
  const choices = ['A', 'B', 'C', 'D']
  for (let i = 1; i <= 150; i += 1) {
    answers[String(i)] = i % 10 === 0 ? null : choices[(i - 1) % 4]
  }
  return JSON.stringify(answers, null, 2)
}

export function ScanningPage() {
  const [sheets, setSheets] = useState<ScannedSheet[]>([])
  const [candidateId, setCandidateId] = useState('')
  const [allocationId, setAllocationId] = useState('')
  const [answersJson, setAnswersJson] = useState(() => generateSampleAnswers())
  const [image, setImage] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadSheets = useCallback(async () => {
    try {
      const res = await apiRequest<{ sheets: ScannedSheet[] }>('scanning', '/api/scans/sheets')
      setSheets(res.sheets)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load scanned sheets.')
    }
  }, [])

  useEffect(() => {
    void loadSheets()
  }, [loadSheets])

  async function lookupAllocation() {
    if (!candidateId.trim()) return
    setError('')
    try {
      const res = await apiRequest<{ allocation: { id: string } }>(
        'allocation',
        `/api/allocations/${encodeURIComponent(candidateId.trim())}`,
      )
      setAllocationId(res.allocation.id)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Allocation not found for candidate.')
    }
  }

  async function handleUpload(event: FormEvent) {
    event.preventDefault()
    setError('')
    setMessage('')
    if (!image) {
      setError('Select a JPEG, PNG, or WebP sheet image.')
      return
    }
    try {
      JSON.parse(answersJson)
    } catch {
      setError('Structured answers must be valid JSON.')
      return
    }

    setBusy(true)
    try {
      const formData = new FormData()
      formData.append('candidateId', candidateId.trim())
      formData.append('allocationId', allocationId.trim())
      formData.append('answers', answersJson)
      formData.append('image', image)

      const res = await apiRequest<{ sheetId: string; duplicate: boolean }>(
        'scanning',
        '/api/scans/sheets',
        { method: 'POST', formData },
      )
      setMessage(
        res.duplicate
          ? `Duplicate upload detected safely; returned existing sheet ${res.sheetId}.`
          : `Uploaded sheet ${res.sheetId} and queued sheet.score-requested event.`,
      )
      await loadSheets()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sheet upload failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 6"
        title="Scanning & Answer-Sheet Upload"
        description="Upload candidate OMR sheet images (stored in MinIO/Silo) with structured 150-question answers and trigger ScoringWorker."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <div className="content-grid">
        <form className="panel card-pad" onSubmit={(e) => void handleUpload(e)}>
          <div className="panel-heading">
            <div>
              <h2>Upload Scanned Sheet</h2>
              <p>Validates current allocation &amp; deduplicates by checksum</p>
            </div>
          </div>
          <label className="field-label">
            Candidate UUID *
            <div className="row-wrap">
              <input
                value={candidateId}
                onChange={(e) => setCandidateId(e.target.value)}
                placeholder="Candidate UUID"
                required
              />
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void lookupAllocation()}
              >
                Lookup Allocation
              </button>
            </div>
          </label>
          <label className="field-label">
            Current Allocation UUID *
            <input
              value={allocationId}
              onChange={(e) => setAllocationId(e.target.value)}
              placeholder="Allocation UUID"
              required
            />
          </label>
          <label className="field-label">
            Sheet Image (PNG / JPEG / WebP) *
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setImage(e.target.files?.[0] ?? null)}
              required
            />
          </label>
          <label className="field-label">
            Structured Answers JSON (1..150) *
            <textarea
              className="json-editor"
              rows={8}
              value={answersJson}
              onChange={(e) => setAnswersJson(e.target.value)}
            />
          </label>
          <div className="btn-row">
            <button className="primary-btn" type="submit" disabled={busy}>
              {busy ? 'Uploading…' : 'Upload & Queue Scoring →'}
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setAnswersJson(generateSampleAnswers())}
            >
              Reset Sample Answers
            </button>
          </div>
        </form>

        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Uploaded Sheets</h2>
              <p>Scanning &amp; worker status</p>
            </div>
            <button type="button" className="secondary-btn" onClick={() => void loadSheets()}>
              Refresh
            </button>
          </div>
          {sheets.length === 0 ? (
            <p className="muted-text">No sheets uploaded yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Sheet ID</th>
                    <th>Candidate</th>
                    <th>Key</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sheets.map((s) => (
                    <tr key={s.sheetId}>
                      <td>
                        <code>{s.sheetId.slice(0, 8)}…</code>
                      </td>
                      <td>
                        <code>{s.candidateId.slice(0, 8)}…</code>
                      </td>
                      <td>v{s.answerKeyVersion}</td>
                      <td>
                        <StatusPill status={s.uploadStatus} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
