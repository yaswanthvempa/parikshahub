import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import './App.css'
import { Layout } from './components/Layout'
import { AuthProvider } from './lib/auth'
import { AdminLoginPage } from './pages/admin/AdminLoginPage'
import { AdmitCardsPage } from './pages/admin/AdmitCardsPage'
import { AllocationsPage } from './pages/admin/AllocationsPage'
import { AnswerKeysPage } from './pages/admin/AnswerKeysPage'
import { ApiConsolePage } from './pages/admin/ApiConsolePage'
import { ApplicantsPage } from './pages/admin/ApplicantsPage'
import { CreateRevisionPage } from './pages/admin/CreateRevisionPage'
import { MonitoringPage } from './pages/admin/MonitoringPage'
import { NotificationsPage } from './pages/admin/NotificationsPage'
import { PaymentsPage } from './pages/admin/PaymentsPage'
import { RevisionsPage } from './pages/admin/RevisionsPage'
import { ScanningPage } from './pages/admin/ScanningPage'
import { ScoringPage } from './pages/admin/ScoringPage'
import { SystemHealthPage } from './pages/admin/SystemHealthPage'
import { CandidateAdmitCardPage } from './pages/candidate/CandidateAdmitCardPage'
import { CandidateAllocationPage } from './pages/candidate/CandidateAllocationPage'
import { CandidateApplicationPage } from './pages/candidate/CandidateApplicationPage'
import { CandidateHomePage } from './pages/candidate/CandidateHomePage'
import { CandidateLoginPage } from './pages/candidate/CandidateLoginPage'
import { CandidatePaymentPage } from './pages/candidate/CandidatePaymentPage'
import { CandidatePreferencesPage } from './pages/candidate/CandidatePreferencesPage'
import { CandidateRegisterPage } from './pages/candidate/CandidateRegisterPage'
import { CandidateResultsPage } from './pages/candidate/CandidateResultsPage'
import { MeritListPage } from './pages/candidate/MeritListPage'
import { VerifyQrPage } from './pages/candidate/VerifyQrPage'

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<CandidateHomePage />} />
            <Route path="/candidate/register" element={<CandidateRegisterPage />} />
            <Route path="/candidate/login" element={<CandidateLoginPage />} />
            <Route path="/candidate/payment" element={<CandidatePaymentPage />} />
            <Route path="/candidate/application" element={<CandidateApplicationPage />} />
            <Route path="/candidate/preferences" element={<CandidatePreferencesPage />} />
            <Route path="/candidate/allocation" element={<CandidateAllocationPage />} />
            <Route path="/candidate/admit-card" element={<CandidateAdmitCardPage />} />
            <Route path="/verify" element={<VerifyQrPage />} />
            <Route path="/candidate/results" element={<CandidateResultsPage />} />
            <Route path="/candidate/merit-list" element={<MeritListPage />} />

            <Route path="/admin/health" element={<SystemHealthPage />} />
            <Route path="/admin/monitoring" element={<MonitoringPage />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route path="/admin/applicants" element={<ApplicantsPage />} />
            <Route path="/admin/payments" element={<PaymentsPage />} />
            <Route path="/admin/allocations" element={<AllocationsPage />} />
            <Route path="/admin/admit-cards" element={<AdmitCardsPage />} />
            <Route path="/admin/scanning" element={<ScanningPage />} />
            <Route path="/admin/answer-keys" element={<AnswerKeysPage />} />
            <Route path="/admin/scoring" element={<ScoringPage />} />
            <Route path="/admin/revisions/new" element={<CreateRevisionPage />} />
            <Route path="/admin/revisions" element={<RevisionsPage />} />
            <Route path="/admin/notifications" element={<NotificationsPage />} />
            <Route path="/admin/api-console" element={<ApiConsolePage />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
