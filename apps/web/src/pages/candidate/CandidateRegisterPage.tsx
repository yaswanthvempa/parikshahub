import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type District = { id: string; name: string }

type RegisterResponse = {
  id: number
  candidateId: string
  applicationId: string
  fullName: string
  email: string
  mobile: string
  dateOfBirth: string
  accessibilityNeeds: string
  accessToken: string
}

export function CandidateRegisterPage() {
  const navigate = useNavigate()
  const { setSession } = useAuth()
  const [districts, setDistricts] = useState<District[]>([])
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [mobile, setMobile] = useState('')
  const [dateOfBirth, setDateOfBirth] = useState('1999-05-15')
  const [password, setPassword] = useState('')
  const [accessibilityNeeds, setAccessibilityNeeds] = useState('none')
  const [pref1, setPref1] = useState('')
  const [pref2, setPref2] = useState('')
  const [pref3, setPref3] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<RegisterResponse | null>(null)

  useEffect(() => {
    apiRequest<{ districts: District[] }>('allocation', '/api/allocations/reference', {
      token: null,
    })
      .then((res) => {
        setDistricts(res.districts)
        if (res.districts.length >= 3) {
          setPref1(res.districts[0].id)
          setPref2(res.districts[1].id)
          setPref3(res.districts[2].id)
        }
      })
      .catch(() => undefined)
  }, [])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')

    if (!fullName.trim() || !email.trim() || !mobile.trim()) {
      setError('Full name, email, and mobile number are required.')
      return
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return
    }
    if (!pref1 || !pref2 || !pref3 || new Set([pref1, pref2, pref3]).size !== 3) {
      setError('Please select 3 distinct district preferences.')
      return
    }

    setBusy(true)
    try {
      const response = await apiRequest<RegisterResponse>(
        'application',
        '/api/applicants',
        {
          method: 'POST',
          token: null,
          body: {
            fullName: fullName.trim(),
            email: email.trim(),
            mobile: mobile.trim(),
            dateOfBirth,
            password,
            accessibilityNeeds,
            districtPreferences: [
              { districtId: pref1, rank: 1 },
              { districtId: pref2, rank: 2 },
              { districtId: pref3, rank: 3 },
            ],
          },
        },
      )

      setSession({
        token: response.accessToken,
        user: {
          role: 'candidate',
          applicantId: response.id,
          candidateId: response.candidateId,
          applicationId: response.applicationId,
          fullName: response.fullName,
          email: response.email,
        },
      })
      setCreated(response)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 1"
        title="Applicant Registration"
        description="Register your candidate profile, accessibility accommodation, and 3 ranked district preferences."
      />

      {districts.length < 3 && (
        <AlertBox kind="warning">
          Fewer than 3 districts exist in the allocation catalog. Ask an Admin to{' '}
          <Link to="/admin/applicants">Seed Demo Exam Infrastructure</Link> first.
        </AlertBox>
      )}

      {error && <AlertBox kind="error">{error}</AlertBox>}

      {created ? (
        <section className="panel card-pad">
          <AlertBox kind="success">
            Registration complete! You are signed in as <strong>{created.fullName}</strong>.
          </AlertBox>
          <div className="kv-grid mt-12">
            <div>
              <span className="kv-label">Applicant ID</span>
              <code>{created.id}</code>
            </div>
            <div>
              <span className="kv-label">Candidate UUID</span>
              <code>{created.candidateId}</code>
            </div>
            <div>
              <span className="kv-label">Application UUID</span>
              <code>{created.applicationId}</code>
            </div>
          </div>
          <div className="btn-row mt-16">
            <button
              type="button"
              className="primary-btn"
              onClick={() => navigate('/candidate/payment')}
            >
              Proceed to Payment →
            </button>
            <Link className="secondary-btn" to="/candidate/application">
              View Application Status
            </Link>
          </div>
        </section>
      ) : (
        <form className="panel card-pad form-grid" onSubmit={(e) => void handleSubmit(e)}>
          <label className="field-label">
            Full Name *
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g., Asha Kulkarni"
              required
            />
          </label>
          <label className="field-label">
            Email Address *
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="asha@example.com"
              required
            />
          </label>
          <label className="field-label">
            Mobile Number *
            <input
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="+919876543210"
              required
            />
          </label>
          <label className="field-label">
            Date of Birth *
            <input
              type="date"
              value={dateOfBirth}
              onChange={(e) => setDateOfBirth(e.target.value)}
              required
            />
          </label>
          <label className="field-label">
            Portal Password * (min 6 chars)
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={6}
              placeholder="Choose a password"
              required
            />
          </label>
          <label className="field-label">
            Accessibility Requirements
            <select
              value={accessibilityNeeds}
              onChange={(e) => setAccessibilityNeeds(e.target.value)}
            >
              <option value="none">None</option>
              <option value="ground_floor">Ground floor access required</option>
              <option value="scribe">Scribe assistance required</option>
              <option value="both">Both ground floor &amp; scribe</option>
            </select>
          </label>

          <label className="field-label">
            District Preference 1 (Highest) *
            <select value={pref1} onChange={(e) => setPref1(e.target.value)} required>
              <option value="">Select district 1</option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            District Preference 2 *
            <select value={pref2} onChange={(e) => setPref2(e.target.value)} required>
              <option value="">Select district 2</option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            District Preference 3 *
            <select value={pref3} onChange={(e) => setPref3(e.target.value)} required>
              <option value="">Select district 3</option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>

          <div className="form-actions">
            <button className="primary-btn" type="submit" disabled={busy || districts.length < 3}>
              {busy ? 'Registering…' : 'Submit Registration →'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
