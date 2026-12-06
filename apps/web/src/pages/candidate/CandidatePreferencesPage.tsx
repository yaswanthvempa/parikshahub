import { useEffect, useState, type FormEvent } from 'react'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type District = { id: string; name: string }
type ApplicantDetail = {
  id: number
  districtPreferences: Array<{ districtId: string; rank: number }> | null
}

export function CandidatePreferencesPage() {
  const { session } = useAuth()
  const [applicantId, setApplicantId] = useState(
    session?.user.applicantId ? String(session.user.applicantId) : '',
  )
  const [districts, setDistricts] = useState<District[]>([])
  const [pref1, setPref1] = useState('')
  const [pref2, setPref2] = useState('')
  const [pref3, setPref3] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    apiRequest<{ districts: District[] }>('allocation', '/api/allocations/reference', {
      token: null,
    })
      .then((res) => setDistricts(res.districts))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    const id = Number(applicantId)
    if (!Number.isInteger(id) || id <= 0) return
    apiRequest<ApplicantDetail>('application', `/api/applicants/${id}`)
      .then((app) => {
        const sorted = [...(app.districtPreferences ?? [])].sort((a, b) => a.rank - b.rank)
        if (sorted.length === 3) {
          setPref1(sorted[0].districtId)
          setPref2(sorted[1].districtId)
          setPref3(sorted[2].districtId)
        }
      })
      .catch(() => undefined)
  }, [applicantId])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setSuccess('')

    const id = Number(applicantId)
    if (!Number.isInteger(id) || id <= 0) {
      setError('Valid applicant ID is required.')
      return
    }
    if (!pref1 || !pref2 || !pref3 || new Set([pref1, pref2, pref3]).size !== 3) {
      setError('Select 3 unique districts.')
      return
    }

    setBusy(true)
    try {
      await apiRequest('application', `/api/applicants/${id}/preferences`, {
        method: 'PUT',
        body: {
          districtPreferences: [
            { districtId: pref1, rank: 1 },
            { districtId: pref2, rank: 2 },
            { districtId: pref3, rank: 3 },
          ],
        },
      })
      setSuccess(
        'District preferences updated and queued via application.submitted outbox event.',
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update preferences.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 4"
        title="District Preference Information"
        description="Review or update your 3 ranked district choices before seat allocation runs."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}
      {success && <AlertBox kind="success">{success}</AlertBox>}

      <form className="panel card-pad narrow-panel" onSubmit={(e) => void handleSubmit(e)}>
        <label className="field-label">
          Applicant ID
          <input
            value={applicantId}
            onChange={(e) => setApplicantId(e.target.value)}
            required
          />
        </label>
        {[
          { label: 'Rank 1 (First Choice)', val: pref1, set: setPref1 },
          { label: 'Rank 2 (Second Choice)', val: pref2, set: setPref2 },
          { label: 'Rank 3 (Third Choice)', val: pref3, set: setPref3 },
        ].map((item) => (
          <label className="field-label" key={item.label}>
            {item.label}
            <select
              value={item.val}
              onChange={(e) => item.set(e.target.value)}
              required
            >
              <option value="">Select district</option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button className="primary-btn" type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save Preferences →'}
        </button>
      </form>
    </div>
  )
}
