import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'

type NavItem = { to: string; label: string; end?: boolean }
type NavGroup = { heading: string; items: NavItem[] }

const candidateNav: NavGroup[] = [
  {
    heading: 'Overview',
    items: [
      { to: '/', label: 'Candidate Home', end: true },
      { to: '/candidate/register', label: '1. Applicant Registration' },
      { to: '/candidate/login', label: 'Candidate Sign In' },
    ],
  },
  {
    heading: 'Application & Allocation',
    items: [
      { to: '/candidate/payment', label: '2. Payment & Fee Waiver' },
      { to: '/candidate/application', label: '3. Application Status' },
      { to: '/candidate/preferences', label: '4. District Preferences' },
      { to: '/candidate/allocation', label: '5. Allocation Status' },
    ],
  },
  {
    heading: 'Admit Card & Results',
    items: [
      { to: '/candidate/admit-card', label: '6. Admit Card & PDF' },
      { to: '/verify', label: '7. QR Verification' },
      { to: '/candidate/results', label: '8. Candidate Result Lookup' },
      { to: '/candidate/merit-list', label: '9. Merit List' },
    ],
  },
]

const adminNav: NavGroup[] = [
  {
    heading: 'Operations & Access',
    items: [
      { to: '/admin/health', label: '1. System Health' },
      { to: '/admin/monitoring', label: '2. Services & Workers' },
      { to: '/admin/login', label: 'Staff Sign In' },
    ],
  },
  {
    heading: 'Admissions & Allocation',
    items: [
      { to: '/admin/applicants', label: '3. Applicant Management' },
      { to: '/admin/payments', label: '4. Payment Management' },
      { to: '/admin/allocations', label: '5. Allocation Execution' },
      { to: '/admin/admit-cards', label: '6. Admit-Card Pipeline' },
    ],
  },
  {
    heading: 'Scanning, Keys & Results',
    items: [
      { to: '/admin/scanning', label: '7. Scanning & Upload' },
      { to: '/admin/answer-keys', label: '8. Answer-Key Management' },
      { to: '/admin/scoring', label: '9. Scoring Status' },
      { to: '/admin/revisions/new', label: '10. Create Result Revision' },
      { to: '/admin/revisions', label: '11. Result Publication' },
      { to: '/admin/notifications', label: '12. Notification Delivery' },
      { to: '/admin/api-console', label: 'Raw API Console' },
    ],
  },
]

export function Layout() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { session, logout } = useAuth()
  const isAdminArea = pathname.startsWith('/admin')
  const groups = isAdminArea ? adminNav : candidateNav

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <Link className="brand" to="/">
            <span className="brand-mark">P</span>
            <span>
              Pariksha<span className="brand-light">Hub</span>
            </span>
          </Link>
          <div className="portal-switch" role="navigation" aria-label="Portal Switcher">
            <Link
              to="/"
              className={`portal-tab ${!isAdminArea ? 'active' : ''}`}
            >
              Candidate Portal
            </Link>
            <Link
              to="/admin/health"
              className={`portal-tab ${isAdminArea ? 'active' : ''}`}
            >
              Recruitment Board Admin
            </Link>
          </div>
        </div>
        <div className="topbar-right">
          {session ? (
            <div className="session-badge">
              <span className="status-dot" />
              <span>
                {session.user.role.toUpperCase()}:{' '}
                {session.user.fullName ?? session.user.username ?? session.user.email}
              </span>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  logout()
                  navigate(isAdminArea ? '/admin/login' : '/')
                }}
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="session-badge">
              <span className="status-dot muted-dot" />
              <span>Not signed in</span>
              <Link
                className="ghost-btn"
                to={isAdminArea ? '/admin/login' : '/candidate/login'}
              >
                Sign in
              </Link>
            </div>
          )}
        </div>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <div className="side-label">
            {isAdminArea ? 'BOARD ADMIN CONSOLE' : 'CANDIDATE PORTAL'}
          </div>
          {groups.map((group) => (
            <section className="nav-group" key={group.heading}>
              <h2>{group.heading}</h2>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `nav-item ${isActive ? 'active' : ''}`
                  }
                >
                  <span className="nav-indicator" />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </section>
          ))}
          <div className="sidebar-foot">
            <span className="lock-icon">ⓘ</span>
            <span>
              Local assessment demo. Role tokens are HMAC-signed with scrypt-hashed
              passwords; payment/SMS/OCR use local simulators.
            </span>
          </div>
        </aside>

        <main className="main-content">
          <Outlet />
          <footer className="page-footer">
            <span>ParikshaHub Recruitment Examination Platform</span>
            <span>4 Microservices · PostgreSQL · RabbitMQ · MinIO/Silo</span>
          </footer>
        </main>
      </div>
    </div>
  )
}
