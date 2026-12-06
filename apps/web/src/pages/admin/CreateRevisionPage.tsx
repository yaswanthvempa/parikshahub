import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type ScoredManifest = {
  examId: string
  shifts: Array<{
    shiftId: string
    answerKeyVersion: number
    candidates: Array<{
      candidateId: string
      sheetId: string
      mobile: string
      dateOfBirth: string
      scoring: {
        rawScoringResultId: string
        correctCount: number
        wrongCount: number
        blankCount: number
        droppedCount: number
        rawMarks: number
        scoredAt: string
      }
    }>
  }>
  expectedCandidates: number
  scoredCandidates: number
}

export function CreateRevisionPage() {
  const navigate = useNavigate()
  const [examId, setExamId] = useState('')
  const [reason, setReason] = useState('Initial final result publication')
  const [normalizationVersion, setNormalizationVersion] = useState('1')
  const [scheduledAt, setScheduledAt] = useState('')
  const [shiftsJson, setShiftsJson] = useState('[]')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function prefillFromRawScores() {
    setError('')
    const targetExamId = examId.trim()
    if (!targetExamId) {
      setError('Enter an exam UUID before loading scored results.')
      return
    }
    try {
      const res = await apiRequest<ScoredManifest>(
        'result',
        `/api/result-revisions/manifest?examId=${encodeURIComponent(targetExamId)}`,
      )
      if (
        res.examId !== targetExamId ||
        res.expectedCandidates === 0 ||
        res.scoredCandidates !== res.expectedCandidates ||
        res.shifts.length === 0
      ) {
        setError('The result service did not return a complete scored manifest.')
        return
      }
      setShiftsJson(JSON.stringify(res.shifts, null, 2))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load scored results.')
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')
    let shifts: unknown
    try {
      shifts = JSON.parse(shiftsJson)
    } catch {
      setError('Shifts manifest must be valid JSON.')
      return
    }
    if (
      !Array.isArray(shifts) ||
      shifts.length === 0 ||
      shifts.some(
        (shift) =>
          typeof shift !== 'object' ||
          shift === null ||
          !('candidates' in shift) ||
          !Array.isArray(shift.candidates) ||
          shift.candidates.length === 0,
      )
    ) {
      setError('Manifest must include at least one scored candidate for every shift.')
      return
    }

    setBusy(true)
    try {
      await apiRequest('result', '/api/result-revisions', {
        method: 'POST',
        body: {
          examId: examId.trim(),
          reason: reason.trim(),
          normalizationVersion: Number(normalizationVersion),
          scheduledAt: scheduledAt.trim() ? new Date(scheduledAt).toISOString() : null,
          shifts,
        },
      })
      navigate('/admin/revisions')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create revision.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 9"
        title="Result Revision Creation"
        description="Create an immutable numbered result revision with a reason, final shift answer-key versions, and candidate manifest."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <form className="panel card-pad" onSubmit={(e) => void handleSubmit(e)}>
        <div className="btn-row mb-16">
          <button
            type="button"
            className="secondary-btn"
            onClick={() => void prefillFromRawScores()}
          >
            Auto-populate Manifest from Scored Results
          </button>
        </div>
        <div className="form-grid">
          <label className="field-label">
            Exam UUID *
            <input value={examId} onChange={(e) => setExamId(e.target.value)} required />
          </label>
          <label className="field-label">
            Normalization Version *
            <input
              type="number"
              min={1}
              value={normalizationVersion}
              onChange={(e) => setNormalizationVersion(e.target.value)}
              required
            />
          </label>
          <label className="field-label">
            Revision Reason *
            <input value={reason} onChange={(e) => setReason(e.target.value)} required />
          </label>
          <label className="field-label">
            Optional Scheduled Publish Time
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
            />
          </label>
        </div>

        <label className="field-label mt-12">
          Shift &amp; Candidate Manifest JSON *
          <textarea
            className="json-editor"
            rows={12}
            value={shiftsJson}
            onChange={(e) => setShiftsJson(e.target.value)}
          />
        </label>

        <button className="primary-btn mt-12" type="submit" disabled={busy}>
          {busy ? 'Creating Revision…' : 'Create Numbered Revision →'}
        </button>
      </form>
    </div>
  )
}
