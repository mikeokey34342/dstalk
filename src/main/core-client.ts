import { utilityProcess, type UtilityProcess } from 'electron'
import { randomUUID } from 'crypto'
import type { CoreMessage, CoreRequest } from '../shared/core-protocol'
import type { RunEventEnvelope } from '../shared/types'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface CoreRpc {
  request<T>(method: string, payload?: unknown): Promise<T>
  onEvent(listener: (event: RunEventEnvelope) => void): () => void
}

export class CoreClient implements CoreRpc {
  private child: UtilityProcess | null = null
  private pending = new Map<string, PendingRequest>()
  private listeners = new Set<(event: RunEventEnvelope) => void>()
  private readyPromise: Promise<void> | null = null
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  private stopping = false
  private restartCount = 0
  private stderr = ''

  constructor(
    private readonly modulePath: string,
    private readonly userDataPath: string
  ) {}

  async start(): Promise<void> {
    this.stopping = false
    this.restartCount = 0
    await this.launch()
  }

  stop(): Promise<void> {
    this.stopping = true
    this.rejectAll(new Error('CORE_STOPPED'))
    const child = this.child
    if (!child) return Promise.resolve()

    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.child === child) this.child = null
        resolve()
      }
      const timer = setTimeout(finish, 5_000)
      timer.unref()
      child.once('exit', finish)
      try {
        child.kill()
      } catch {
        finish()
      }
    })
  }

  async request<T>(method: string, payload: unknown = {}): Promise<T> {
    await this.ready()
    const child = this.child
    if (!child) throw new Error('CORE_NOT_READY')
    const id = randomUUID()
    const message: CoreRequest = { kind: 'request', id, method, payload }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CORE_REQUEST_TIMEOUT'))
      }, 30_000)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
      child.postMessage(message)
    })
  }

  onEvent(listener: (event: RunEventEnvelope) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private ready(): Promise<void> {
    return this.readyPromise ?? Promise.reject(new Error('CORE_NOT_STARTED'))
  }

  private launch(): Promise<void> {
    this.stderr = ''
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    const child = utilityProcess.fork(this.modulePath, [this.userDataPath], {
      serviceName: 'Dstalk Core',
      stdio: 'pipe'
    })
    this.child = child
    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-8_000)
    })
    child.on('message', (raw: unknown) => this.handleMessage(raw as CoreMessage))
    child.once('exit', (code) => this.handleExit(child, code))
    return this.readyPromise
  }

  private handleMessage(message: CoreMessage): void {
    if (message.kind === 'ready') {
      this.resolveReady?.()
      this.resolveReady = null
      this.rejectReady = null
      return
    }
    if (message.kind === 'event') {
      for (const listener of this.listeners) listener(message.event)
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.ok) pending.resolve(message.result)
    else pending.reject(new Error(message.error ?? 'CORE_REQUEST_FAILED'))
  }

  private handleExit(child: UtilityProcess, code: number): void {
    if (this.child !== child) return
    this.child = null
    const detail = this.stderr.trim().slice(-2_000)
    const error = new Error(`CORE_EXITED:${code}${detail ? `:${detail}` : ''}`)
    this.rejectReady?.(error)
    this.rejectReady = null
    this.resolveReady = null
    this.rejectAll(error)
    if (!this.stopping && this.restartCount < 1) {
      this.restartCount += 1
      void this.launch().catch(() => {})
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
