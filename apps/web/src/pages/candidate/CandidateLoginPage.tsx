import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { useAuth } from '../../lib/auth'

export function CandidateLoginPage() {
  const { loginCandidate } = useAuth()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await loginCandidate(email.trim(), password)
      navigate('/candidate/application')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · AUTHENTICATION"
        title="Candidate Sign In"
        description="Sign in with your registered email and password to view your personal application, admit card, and results."
      />
      {error && <AlertBox kind="error">{error}</AlertBox>}

      <form className="panel card-pad narrow-panel" onSubmit={(e) => void handleSubmit(e)}>
        <label className="field-label">
          Email Address
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label className="field-label">
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        <div className="btn-row mt-12">
          <button className="primary-btn" type="submit" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign In →'}
          </button>
          <Link className="secondary-btn" to="/candidate/register">
            New Applicant? Register
          </Link>
        </div>
      </form>
    </div>
  )
}
