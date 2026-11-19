import type { FetchLike } from '@/lib/mailbox/client'
import { handleRequest, type KvLike, type MailboxEnv } from '@/lib/mailbox/workerHandler'

/** Помощники тестов ящика: KV в памяти и «сеть» поверх настоящего обработчика Worker. */

export const CAPTURE = 'c'.repeat(43)
export const PULL = 'p'.repeat(43)
export const URL_BASE = 'https://box.example.workers.dev'

export interface MemoryKv extends KvLike {
  map: Map<string, string>
}

export function memoryKv(): MemoryKv {
  const map = new Map<string, string>()
  return {
    map,
    async get(key) {
      return map.get(key) ?? null
    },
    async put(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      map.delete(key)
    },
    async list({ prefix, limit = 1000 }) {
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort()
      return { keys: names.slice(0, limit).map((name) => ({ name })) }
    },
  }
}

export function makeEnv(kv: KvLike = memoryKv()): MailboxEnv {
  return { MAILBOX: kv, CAPTURE_TOKEN: CAPTURE, PULL_TOKEN: PULL }
}

/** fetch, который отвечает настоящим обработчиком Worker. now двигается вручную: ключи записей упорядочены по времени. */
export function fetchTo(env: MailboxEnv, clock: { now: number } = { now: 1_800_000_000_000 }): FetchLike {
  return (input, init) => {
    clock.now += 1
    return handleRequest(new Request(input, init), env, clock.now)
  }
}

/** Отправка записи «с телефона»: POST /v1/drop с токеном приёма. */
export function phoneDrop(fetchImpl: FetchLike, body: unknown, token: string = CAPTURE): Promise<Response> {
  return fetchImpl(`${URL_BASE}/v1/drop`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
