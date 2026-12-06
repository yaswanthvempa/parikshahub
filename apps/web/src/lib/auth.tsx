import { createContext, useContext, useState, type ReactNode } from 'react'
import { apiRequest } from './api'

export type SessionUser = {
  role: 'candidate' | 'admin' | 'controller' | 'operator'
  applicantId?: number
  candidateId?: string
  applicationId?: string
  fullName?: string
  email?: string
  username?: string
  displayName?: string
}

type SessionState = {
  token: string
  user: SessionUser
} | null

type AuthContextValue = {
  session: SessionState
  isStaff: boolean
  isCandidate: boolean
  setSession: (next: SessionState) => void
  loginCandidate: (email: string, password: string) => Promise<SessionUser>
  loginStaff: (username: string, password: string) => Promise<SessionUser>
  logout: () => void
}

const STORAGE_KEY = 'parikshahub_session'

function loadInitialSession(): SessionState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SessionState
    if (parsed && typeof parsed.token === 'string' && parsed.user?.role) {
      return parsed
    }
  } catch {
    // ignore corrupted storage
  }
  return null
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<SessionState>(() => loadInitialSession())

  function setSession(next: SessionState) {
    setSessionState(next)
    if (next) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } else {
      localStorage.removeItem(STORAGE_KEY)
    }
  }

  async function loginCandidate(email: string, password: string): Promise<SessionUser> {
    const res = await apiRequest<{ token: string; user: SessionUser }>(
      'application',
      '/api/auth/login',
      { method: 'POST', body: { email, password }, token: null },
    )
    setSession({ token: res.token, user: res.user })
    return res.user
  }

  async function loginStaff(username: string, password: string): Promise<SessionUser> {
    const res = await apiRequest<{ token: string; user: SessionUser }>(
      'application',
      '/api/auth/login',
      { method: 'POST', body: { username, password }, token: null },
    )
    setSession({ token: res.token, user: res.user })
    return res.user
  }

  function logout() {
    setSession(null)
  }

  const isStaff =
    session?.user.role === 'admin' ||
    session?.user.role === 'controller' ||
    session?.user.role === 'operator'
  const isCandidate = session?.user.role === 'candidate'

  return (
    <AuthContext.Provider
      value={{
        session,
        isStaff,
        isCandidate,
        setSession,
        loginCandidate,
        loginStaff,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider')
  }
  return ctx
}
