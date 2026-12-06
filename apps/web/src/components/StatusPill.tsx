export function StatusPill({
  status,
}: {
  status: string
}) {
  const normalized = status.toLowerCase()
  let tone = 'neutral'
  if (
    ['ok', 'paid', 'eligible', 'ready', 'completed', 'delivered', 'published', 'processed', 'verified'].includes(
      normalized,
    )
  ) {
    tone = 'success'
  } else if (['pending', 'running', 'collecting', 'queued', 'retrying', 'sent', 'uploaded', 'processing', 'pending_payment', 'pending_preferences'].includes(normalized)) {
    tone = 'warning'
  } else if (['failed', 'unavailable', 'withdrawn', 'error', 'invalid'].includes(normalized)) {
    tone = 'danger'
  }

  return <span className={`pill pill-${tone}`}>{status}</span>
}

export function AlertBox({
  kind,
  children,
}: {
  kind: 'info' | 'success' | 'error' | 'warning'
  children: React.ReactNode
}) {
  return <div className={`alert-box alert-${kind}`}>{children}</div>
}

export function PageHeader({
  eyebrow,
  title,
  description,
  right,
}: {
  eyebrow: string
  title: string
  description: string
  right?: React.ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {right ? <div>{right}</div> : null}
    </div>
  )
}
