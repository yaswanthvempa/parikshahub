import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertBox, PageHeader } from '../../components/StatusPill'
import { useAuth } from '../../lib/auth'

export function AdminLoginPage() {
  const { loginStaff, session, isStaff } = useAuth()
  const navigate = useNavigate()
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('Admin@123')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await loginStaff(username.trim(), password)
      navigate('/admin/health')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Staff login failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="RECRUITMENT BOARD ADMIN · AUTHENTICATION"
        title="Staff Sign In (Local Demo RBAC)"
        description="Sign in as Admin, Controller of Examinations, or Operator to manage allocations, answer keys, revisions, and workers."
      />

      <AlertBox kind="warning">
        <strong>Local Demo Limitation:</strong> Demo staff credentials below are for
        local assessment verification only. Passwords are verified with scrypt and
        HMAC-SHA256 tokens, but do not expose demo credentials on a public network.
      </AlertBox>

      {error && <AlertBox kind="error">{error}</AlertBox>}
      {isStaff && session && (
        <AlertBox kind="success">
          Signed in as <strong>{session.user.username}</strong> ({session.user.role}).
        </AlertBox>
      )}

      <div className="content-grid mt-12">
        <form className="panel card-pad" onSubmit={(e) => void handleSubmit(e)}>
          <label className="field-label">
            Username
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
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
          <button className="primary-btn" type="submit" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign In to Admin Console →'}
          </button>
        </form>

        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Demo Staff Accounts</h2>
              <p>Click to pre-fill local demo credentials</p>
            </div>
          </div>
          <div className="stack-gap">
            {[
              { user: 'admin', pass: 'Admin@123', desc: 'Full Recruitment Board Admin' },
              { user: 'controller', pass: 'Controller@123', desc: 'Controller of Examinations' },
              { user: 'operator', pass: 'Operator@123', desc: 'Scanning & Operations' },
            ].map((acc) => (
              <div className="sub-card row-between" key={acc.user}>
                <div>
                  <strong>{acc.user}</strong> · <code>{acc.pass}</code>
                  <div className="muted-text small-text">{acc.desc}</div>
                </div>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    setUsername(acc.user)
                    setPassword(acc.pass)
                  }}
                >
                  Use
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
