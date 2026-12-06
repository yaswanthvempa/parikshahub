import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'

type KeySummary = {
  examId: string
  shiftId: string
  version: number
  questionCount: number
  droppedCount: number
  createdAt: string
}

type QuestionItem = {
  questionNumber: number
  acceptedAnswers: string[]
  isDropped: boolean
}

function default150Questions(): QuestionItem[] {
  const choices = ['A', 'B', 'C', 'D']
  return Array.from({ length: 150 }, (_, idx) => ({
    questionNumber: idx + 1,
    acceptedAnswers: [choices[idx % 4]],
    isDropped: false,
  }))
}

export function AnswerKeysPage() {
  const [keys, setKeys] = useState<KeySummary[]>([])
  const [shifts, setShifts] = useState<Array<{ id: string; examId: string; shiftNumber: number }>>([])
  const [examId, setExamId] = useState('')
  const [shiftId, setShiftId] = useState('')
  const [version, setVersion] = useState('1')
  const [questionsJson, setQuestionsJson] = useState(() =>
    JSON.stringify(default150Questions(), null, 2),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadData = useCallback(async () => {
    try {
      const [keysRes, refRes] = await Promise.all([
        apiRequest<{ answerKeys: KeySummary[] }>('scanning', '/api/answer-keys'),
        apiRequest<{ shifts: Array<{ id: string; examId: string; shiftNumber: number }> }>(
          'allocation',
          '/api/allocations/reference',
        ),
      ])
      setKeys(keysRes.answerKeys)
      setShifts(refRes.shifts)
      if (!shiftId && refRes.shifts[0]) {
        setExamId(refRes.shifts[0].examId)
        setShiftId(refRes.shifts[0].id)
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load answer keys.')
    }
  }, [shiftId])

  useEffect(() => {
    void loadData()
  }, [loadData])

  function applyScenario10DemoChanges() {
    const parsed = JSON.parse(questionsJson) as QuestionItem[]
    const updated = parsed.map((q) => {
      if (q.questionNumber === 1) return { ...q, acceptedAnswers: ['B'], isDropped: false }
      if (q.questionNumber === 2) return { ...q, acceptedAnswers: ['C'], isDropped: false }
      if (q.questionNumber === 3) return { ...q, acceptedAnswers: ['D'], isDropped: false }
      if (q.questionNumber === 4) return { ...q, acceptedAnswers: [], isDropped: true }
      return q
    })
    setQuestionsJson(JSON.stringify(updated, null, 2))
    setVersion((prev) => String(Math.max(2, Number(prev) + 1)))
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    setError('')
    setMessage('')
    let parsedQuestions: unknown
    try {
      parsedQuestions = JSON.parse(questionsJson)
    } catch {
      setError('Questions field must be valid JSON.')
      return
    }

    setBusy(true)
    try {
      const created = await apiRequest<{ version: number; questionCount: number }>(
        'scanning',
        '/api/answer-keys',
        {
          method: 'POST',
          body: {
            examId: examId.trim(),
            shiftId: shiftId.trim(),
            version: Number(version),
            questions: parsedQuestions,
          },
        },
      )
      setMessage(`Created answer key v${created.version} (${created.questionCount} questions).`)
      await loadData()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Answer key creation failed.')
    } finally {
      setBusy(false)
    }
  }

  async function triggerRescore(k: KeySummary) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await apiRequest<{ queuedSheets: number; totalSheets: number }>(
        'scanning',
        `/api/answer-keys/${k.examId}/${k.shiftId}/${k.version}/rescore`,
        { method: 'POST', body: {} },
      )
      setMessage(
        `Queued ${res.queuedSheets}/${res.totalSheets} sheets for re-scoring against key v${k.version}.`,
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Re-score request failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · SCREEN 7"
        title="Answer-Key Management"
        description="Publish immutable versioned 150-question answer keys (including dropped and multi-answer questions) and trigger re-scoring."
      />

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <div className="content-grid">
        <form className="panel card-pad" onSubmit={(e) => void handleCreate(e)}>
          <div className="panel-heading">
            <div>
              <h2>Create Answer Key Version</h2>
              <p>Immutable once created; changes create a higher version</p>
            </div>
          </div>
          <label className="field-label">
            Shift Preset
            <select
              value={shiftId}
              onChange={(e) => {
                const selected = shifts.find((s) => s.id === e.target.value)
                setShiftId(e.target.value)
                if (selected) setExamId(selected.examId)
              }}
            >
              <option value="">Custom UUIDs below</option>
              {shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  Shift {s.shiftNumber} ({s.id.slice(0, 8)}…)
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            Exam UUID *
            <input value={examId} onChange={(e) => setExamId(e.target.value)} required />
          </label>
          <label className="field-label">
            Shift UUID *
            <input value={shiftId} onChange={(e) => setShiftId(e.target.value)} required />
          </label>
          <label className="field-label">
            Key Version *
            <input
              type="number"
              min={1}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              required
            />
          </label>
          <label className="field-label">
            150 Questions JSON *
            <textarea
              className="json-editor"
              rows={8}
              value={questionsJson}
              onChange={(e) => setQuestionsJson(e.target.value)}
            />
          </label>
          <div className="btn-row">
            <button className="primary-btn" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Create Answer Key Version →'}
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={applyScenario10DemoChanges}
            >
              Apply Scenario 10 Revision (3 changed, 1 dropped)
            </button>
          </div>
        </form>

        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Published Answer Keys</h2>
              <p>Click Re-score Sheets after adding a revised key version</p>
            </div>
            <button type="button" className="secondary-btn" onClick={() => void loadData()}>
              Refresh
            </button>
          </div>
          {keys.length === 0 ? (
            <p className="muted-text">No answer keys created yet.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Shift</th>
                  <th>Ver</th>
                  <th>Dropped</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={`${k.examId}:${k.shiftId}:${k.version}`}>
                    <td>
                      <code>{k.shiftId.slice(0, 8)}…</code>
                    </td>
                    <td>
                      <strong>v{k.version}</strong>
                    </td>
                    <td>{k.droppedCount}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={busy}
                        onClick={() => void triggerRescore(k)}
                      >
                        Re-score Sheets
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  )
}
