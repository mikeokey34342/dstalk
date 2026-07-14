import { join } from 'path'
import type { CoreRequest, CoreResponse } from '../shared/core-protocol'
import { CoreService } from './service'

const parentPort = process.parentPort
if (!parentPort) throw new Error('CORE_PARENT_PORT_MISSING')

const userDataPath = process.argv[2]
if (!userDataPath) throw new Error('CORE_USER_DATA_PATH_MISSING')

const service = new CoreService(join(userDataPath, 'memory.db'), {
  emitEvent: (event) => parentPort.postMessage({ kind: 'event', event })
})
service.open()

parentPort.on('message', (message) => {
  const request = message.data as CoreRequest
  if (!request || request.kind !== 'request') return
  void service
    .dispatch(request.method, request.payload)
    .then((result) => {
      const response: CoreResponse = { kind: 'response', id: request.id, ok: true, result }
      parentPort.postMessage(response)
    })
    .catch((error: unknown) => {
      const response: CoreResponse = {
        kind: 'response',
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : 'CORE_REQUEST_FAILED'
      }
      parentPort.postMessage(response)
    })
})

parentPort.postMessage({ kind: 'ready' })

process.on('exit', () => service.close())
