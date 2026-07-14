export interface CoreRequest {
  kind: 'request'
  id: string
  method: string
  payload: unknown
}

export interface CoreResponse {
  kind: 'response'
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

export interface CoreReady {
  kind: 'ready'
}

export interface CoreEvent {
  kind: 'event'
  event: import('./types').RunEventEnvelope
}

export type CoreMessage = CoreResponse | CoreReady | CoreEvent
