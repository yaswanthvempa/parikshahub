import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertBox, PageHeader, StatusPill } from '../../components/StatusPill'
import { ApiError, apiRequest } from '../../lib/api'
import { useAuth } from '../../lib/auth'

type PaymentRecord = {
  id: number
  applicantId: number
  amountInRupees: number
  status: 'pending' | 'paid' | 'failed'
  gatewayPaymentReference: string | null
  hasFullFeeWaiver: boolean
  paidAt: string | null
  createdAt: string
}

export function CandidatePaymentPage() {
  const { session } = useAuth()
  const [applicantIdInput, setApplicantIdInput] = useState(
    session?.user.applicantId ? String(session.user.applicantId) : '',
  )
  const [payment, setPayment] = useState<PaymentRecord | null>(null)
  const [hasFullFeeWaiver, setHasFullFeeWaiver] = useState(false)
  const [gatewayRef, setGatewayRef] = useState(`GW-${Date.now()}`)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const applicantId = Number(applicantIdInput)

  const loadPayment = useCallback(async (id: number) => {
    if (!Number.isInteger(id) || id <= 0) return
    setLoading(true)
    setError('')
    try {
      const data = await apiRequest<PaymentRecord>('application', `/api/payments/${id}`)
      setPayment(data)
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 404) {
        setPayment(null)
      } else {
        setError(err instanceof Error ? err.message : 'Could not fetch payment.')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session?.user.applicantId) {
      setApplicantIdInput(String(session.user.applicantId))
      void loadPayment(session.user.applicantId)
    }
  }, [session?.user.applicantId, loadPayment])

  async function createPayment() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const created = await apiRequest<PaymentRecord>('application', '/api/payments', {
        method: 'POST',
        body: { applicantId, hasFullFeeWaiver },
      })
      setPayment(created)
      setMessage(
        created.hasFullFeeWaiver
          ? 'Full fee waiver applied (₹0). Eligibility event queued for allocation service.'
          : 'Pending ₹500 payment created. Complete simulated payment callback below.',
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create payment.')
    } finally {
      setBusy(false)
    }
  }

  async function confirmCallback(referenceToSend: string) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await apiRequest<{ message: string }>(
        'application',
        '/api/payments/callback',
        {
          method: 'POST',
          body: {
            applicantId,
            gatewayPaymentReference: referenceToSend,
          },
        },
      )
      setMessage(res.message)
      await loadPayment(applicantId)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Payment callback failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="CANDIDATE PORTAL · STEP 2"
        title="Payment & Fee-Waiver Status"
        description="Create your ₹500 examination fee payment (or ₹0 full fee waiver) and confirm payment to trigger allocation eligibility."
      />

      {!session && (
        <AlertBox kind="warning">
          Please <Link to="/candidate/login">sign in</Link> or{' '}
          <Link to="/candidate/register">register</Link> first so your authenticated
          applicant ID is loaded.
        </AlertBox>
      )}
      {error && <AlertBox kind="error">{error}</AlertBox>}
      {message && <AlertBox kind="success">{message}</AlertBox>}

      <section className="panel card-pad mb-16">
        <div className="row-wrap">
          <label className="field-label inline-field">
            Applicant ID
            <input
              value={applicantIdInput}
              onChange={(e) => setApplicantIdInput(e.target.value)}
              placeholder="Applicant ID"
            />
          </label>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => void loadPayment(applicantId)}
            disabled={loading}
          >
            {loading ? 'Checking…' : 'Check Payment Status'}
          </button>
        </div>
      </section>

      {payment ? (
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Payment Record #{payment.id}</h2>
              <p>Applicant #{payment.applicantId}</p>
            </div>
            <StatusPill status={payment.status} />
          </div>

          <div className="kv-grid mb-16">
            <div>
              <span className="kv-label">Amount</span>
              <strong>₹{payment.amountInRupees}</strong>
            </div>
            <div>
              <span className="kv-label">Full Fee Waiver</span>
              <span>{payment.hasFullFeeWaiver ? 'Yes (₹0)' : 'No (₹500)'}</span>
            </div>
            <div>
              <span className="kv-label">Gateway Reference</span>
              <code>{payment.gatewayPaymentReference ?? 'Pending'}</code>
            </div>
            <div>
              <span className="kv-label">Paid At</span>
              <span>{payment.paidAt ? new Date(payment.paidAt).toLocaleString() : '—'}</span>
            </div>
          </div>

          {payment.status === 'pending' && (
            <div className="sub-card">
              <h3>Simulate Payment Gateway Confirmation</h3>
              <p className="muted-text small-text">
                Local gateway simulator: confirms payment once and writes a{' '}
                <code>fee.payment-confirmed</code> outbox event in the same transaction.
              </p>
              <div className="row-wrap mt-12">
                <input
                  value={gatewayRef}
                  onChange={(e) => setGatewayRef(e.target.value)}
                  placeholder="Gateway reference"
                />
                <button
                  type="button"
                  className="primary-btn"
                  disabled={busy}
                  onClick={() => void confirmCallback(gatewayRef)}
                >
                  {busy ? 'Processing…' : 'Confirm Payment →'}
                </button>
              </div>
            </div>
          )}

          {payment.status === 'paid' && payment.gatewayPaymentReference && (
            <div className="btn-row mt-12">
              <button
                type="button"
                className="secondary-btn"
                disabled={busy}
                onClick={() =>
                  void confirmCallback(payment.gatewayPaymentReference ?? '')
                }
              >
                Test Duplicate Callback (Idempotent)
              </button>
              <Link className="primary-btn" to="/candidate/application">
                Check Eligibility Projection →
              </Link>
            </div>
          )}
        </section>
      ) : (
        <section className="panel card-pad">
          <div className="panel-heading">
            <div>
              <h2>Initiate Payment</h2>
              <p>Standard examination fee is ₹500; eligible candidates may claim a full fee waiver.</p>
            </div>
          </div>
          <label className="checkbox-row mb-16">
            <input
              type="checkbox"
              checked={hasFullFeeWaiver}
              onChange={(e) => setHasFullFeeWaiver(e.target.checked)}
            />
            <span>Claim Full Fee Waiver (₹0 fee)</span>
          </label>
          <button
            type="button"
            className="primary-btn"
            disabled={busy || !Number.isInteger(applicantId) || applicantId <= 0}
            onClick={() => void createPayment()}
          >
            {busy ? 'Creating…' : hasFullFeeWaiver ? 'Apply Full Fee Waiver (₹0)' : 'Create ₹500 Payment'}
          </button>
        </section>
      )}
    </div>
  )
}
