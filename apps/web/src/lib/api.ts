export type ServiceName = 'application' | 'allocation' | 'scanning' | 'result'

export const serviceUrls: Record<ServiceName, string> = {
  application: import.meta.env.VITE_APPLICATION_API_URL ?? 'http://localhost:3004',
  allocation: import.meta.env.VITE_ALLOCATION_API_URL ?? 'http://localhost:3000',
  scanning: import.meta.env.VITE_SCANNING_API_URL ?? 'http://localhost:3001',
  result: import.meta.env.VITE_RESULT_API_URL ?? 'http://localhost:3002',
}

export class ApiError extends Error {
  readonly status: number
  readonly body?: unknown

  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export function getStoredToken(): string | null {
  try {
    const raw = localStorage.getItem('parikshahub_session')
    if (!raw) return null
    const parsed = JSON.parse(raw) as { token?: string }
    return typeof parsed.token === 'string' ? parsed.token : null
  } catch {
    return null
  }
}

export async function apiRequest<T = unknown>(
  service: ServiceName,
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT'
    body?: unknown
    formData?: FormData
    token?: string | null
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = {}
  const token = options.token !== undefined ? options.token : getStoredToken()
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }

  let body: BodyInit | undefined
  if (options.formData) {
    body = options.formData
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  const response = await fetch(`${serviceUrls[service]}${path}`, {
    method,
    headers,
    body,
  })

  const text = await response.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }

  if (!response.ok) {
    const msg =
      typeof parsed === 'object' && parsed !== null
        ? ((parsed as { error?: string; message?: string }).error ??
          (parsed as { message?: string }).message ??
          `Request failed with status ${response.status}`)
        : `Request failed with status ${response.status}`
    throw new ApiError(msg, response.status, parsed)
  }

  return parsed as T
}

export async function downloadPdf(
  service: ServiceName,
  path: string,
  filename: string,
  token?: string | null,
): Promise<void> {
  const headers: Record<string, string> = {}
  const resolvedToken = token !== undefined ? token : getStoredToken()
  if (resolvedToken) {
    headers['Authorization'] = `Bearer ${resolvedToken}`
  }

  const response = await fetch(`${serviceUrls[service]}${path}`, {
    method: 'GET',
    headers,
  })

  if (!response.ok) {
    const text = await response.text()
    let message = `Download failed (${response.status})`
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string }
      message = parsed.error ?? parsed.message ?? message
    } catch {
      // ignore non-json error
    }
    throw new ApiError(message, response.status)
  }

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
