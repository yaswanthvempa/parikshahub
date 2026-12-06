import { useMemo, useState } from 'react'
import { PageHeader } from '../../components/StatusPill'
import { getStoredToken, serviceUrls, type ServiceName } from '../../lib/api'

type Method = 'GET' | 'POST'

type Workflow = {
  id: string
  title: string
  group: string
  service: ServiceName
  method: Method
  path: string
  body?: string
  description: string
}

const workflows: Workflow[] = [
  { id: 'health-app', title: 'Application service', group: 'System health', service: 'application', method: 'GET', path: '/health', description: 'Check the application-fee API.' },
  { id: 'health-allocation', title: 'Allocation service', group: 'System health', service: 'allocation', method: 'GET', path: '/health', description: 'Check the allocation-admit API.' },
  { id: 'health-scan', title: 'Scanning service', group: 'System health', service: 'scanning', method: 'GET', path: '/health', description: 'Check the scanning API and its database.' },
  { id: 'health-result', title: 'Result service', group: 'System health', service: 'result', method: 'GET', path: '/health', description: 'Check the result API and its database.' },
  { id: 'register', title: 'Register applicant', group: 'Application & payment', service: 'application', method: 'POST', path: '/api/applicants', body: '{\n  "fullName": "",\n  "email": "",\n  "mobile": ""\n}', description: 'Create a candidate record.' },
  { id: 'payment-create', title: 'Create payment', group: 'Application & payment', service: 'application', method: 'POST', path: '/api/payments', body: '{\n  "applicantId": 0,\n  "hasFullFeeWaiver": false\n}', description: 'Create a ₹500 payment or ₹0 waiver.' },
  { id: 'payment-callback', title: 'Simulate payment callback', group: 'Application & payment', service: 'application', method: 'POST', path: '/api/payments/callback', body: '{\n  "applicantId": 0,\n  "gatewayPaymentReference": ""\n}', description: 'Local callback simulator.' },
  { id: 'allocation-run', title: 'Run allocation', group: 'Allocation & admit card', service: 'allocation', method: 'POST', path: '/api/allocations/run', body: '{}', description: 'Run deterministic allocation.' },
  { id: 'card-issue', title: 'Issue admit card', group: 'Allocation & admit card', service: 'allocation', method: 'POST', path: '/api/admit-cards/{candidateId}', body: '{}', description: 'Queue priority admit card PDF.' },
  { id: 'card-verify', title: 'Verify QR token', group: 'Allocation & admit card', service: 'allocation', method: 'GET', path: '/api/admit-cards/verify/{token}', description: 'Verify QR token.' },
]

export function ApiConsolePage() {
  const [selectedId, setSelectedId] = useState(workflows[0].id)
  const [path, setPath] = useState(workflows[0].path)
  const [body, setBody] = useState('')
  const [response, setResponse] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  const selected = useMemo(
    () => workflows.find((w) => w.id === selectedId) ?? workflows[0],
    [selectedId],
  )

  function chooseWorkflow(w: Workflow) {
    setSelectedId(w.id)
    setPath(w.path)
    setBody(w.body ?? '')
    setResponse('')
    setStatus('')
  }

  async function sendRequest() {
    setBusy(true)
    setResponse('')
    setStatus('')
    try {
      const headers: Record<string, string> = {}
      const token = getStoredToken()
      if (token) headers['Authorization'] = `Bearer ${token}`
      let requestBody: BodyInit | undefined
      if (selected.method === 'POST') {
        headers['Content-Type'] = 'application/json'
        requestBody = body.trim() ? JSON.stringify(JSON.parse(body)) : '{}'
      }
      const res = await fetch(`${serviceUrls[selected.service]}${path}`, {
        method: selected.method,
        headers,
        body: requestBody,
      })
      const text = await res.text()
      setStatus(`${res.status} ${res.statusText}`)
      try {
        setResponse(JSON.stringify(JSON.parse(text), null, 2))
      } catch {
        setResponse(text || '(empty response)')
      }
    } catch (err: unknown) {
      setStatus('Request failed')
      setResponse(err instanceof Error ? err.message : 'Unexpected error.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="ADMIN CONSOLE · RAW API EXPLORER"
        title="Workflow API Console"
        description="Retained raw JSON request/response runner for direct endpoint testing."
      />
      <div className="btn-row mb-16">
        {workflows.map((w) => (
          <button
            key={w.id}
            type="button"
            className={w.id === selected.id ? 'primary-btn' : 'secondary-btn'}
            onClick={() => chooseWorkflow(w)}
          >
            {w.title}
          </button>
        ))}
      </div>
      <div className="content-grid">
        <section className="panel request-panel">
          <div className="panel-heading">
            <div>
              <h2>{selected.title}</h2>
              <p>{selected.description}</p>
            </div>
            <span className="service-tag">{selected.service}</span>
          </div>
          <div className="url-row">
            <span className="method-select">{selected.method}</span>
            <input value={path} onChange={(e) => setPath(e.target.value)} />
          </div>
          {selected.method === 'POST' && (
            <textarea
              className="json-editor"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={10}
              spellCheck={false}
            />
          )}
          <div className="request-footer">
            <span className="base-url">{serviceUrls[selected.service]}</span>
            <button className="send-button" type="button" disabled={busy} onClick={() => void sendRequest()}>
              {busy ? 'Sending…' : 'Send request →'}
            </button>
          </div>
        </section>
        <section className="panel response-panel">
          <div className="panel-heading">
            <div>
              <h2>Response</h2>
              <p>Live API output</p>
            </div>
            {status && (
              <span className={`response-status ${status.startsWith('2') ? 'success' : 'error'}`}>
                {status}
              </span>
            )}
          </div>
          <pre className={response ? 'response-output' : 'response-empty'}>
            {response || 'Send a request to inspect the live JSON response.'}
          </pre>
        </section>
      </div>
    </div>
  )
}
