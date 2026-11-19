import { parseEnvelope, type Envelope } from './seal'

/**
 * Клиент ящика на стороне ПК: запросы к Worker с токеном ПК. Всё ходит через переданный fetch,
 * чтобы тесты не касались сети. Ключ и токен в тексты ошибок не попадают.
 */

export interface MailboxConfig {
  /** Адрес ящика (origin Worker, без пути). */
  url: string
  /** Токен ПК (PULL_TOKEN). */
  token: string
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type MailboxErrorKind = 'config' | 'auth' | 'network' | 'server'

export class MailboxError extends Error {
  readonly kind: MailboxErrorKind
  constructor(kind: MailboxErrorKind, message: string) {
    super(message)
    this.name = 'MailboxError'
    this.kind = kind
  }
}

export const MAILBOX_TIMEOUT_MS = 20_000

/**
 * Адрес ящика: https; http — только для проверки на этом же компьютере (localhost, 127.0.0.1, [::1]).
 * Возвращает текст ошибки или null.
 */
export function mailboxUrlError(raw: string): string | null {
  const s = raw.trim()
  if (!s) return 'Укажите адрес ящика'
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return 'Это не адрес. Пример: https://quickdrop-mailbox.ваш-логин.workers.dev'
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return 'Адрес должен начинаться с https://'
  if (u.username || u.password) return 'В адресе не должно быть логина и пароля'
  return null
}

/** Адрес без пути, параметров и завершающего «/»: именно его хранят и вызывают. */
export function normalizeMailboxUrl(raw: string): string {
  return new URL(raw.trim()).origin
}

/** Токен ящика: 32+ символов base64url, как выдаёт worker/setup.mjs. */
export function isMailboxToken(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(v)
}

export interface PendingEntry {
  id: string
  /** null — конверт повреждён (не та форма). */
  envelope: Envelope | null
  /** Ключ ещё в списке, а запись уже удалена: просто пройти курсором дальше. */
  gone?: boolean
}

async function call(
  cfg: MailboxConfig,
  method: string,
  path: string,
  body: unknown,
  fetchImpl: FetchLike,
): Promise<Record<string, unknown>> {
  const urlError = mailboxUrlError(cfg.url)
  if (urlError) throw new MailboxError('config', urlError)
  if (!isMailboxToken(cfg.token)) throw new MailboxError('config', 'Токен ПК не указан или записан неверно')
  let res: Response
  try {
    res = await fetchImpl(`${normalizeMailboxUrl(cfg.url)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(MAILBOX_TIMEOUT_MS),
    })
  } catch {
    throw new MailboxError('network', 'Ящик не отвечает: проверьте интернет и адрес')
  }
  if (res.status === 401 || res.status === 403) {
    throw new MailboxError('auth', 'Ящик не принял токен: проверьте токен ПК')
  }
  let data: Record<string, unknown> = {}
  try {
    data = (await res.json()) as Record<string, unknown>
  } catch {
    // Тело не JSON: это не наш ящик или сбой Cloudflare — разберёт проверка статуса ниже.
  }
  if (!res.ok || data.ok !== true) {
    const text = typeof data.error === 'string' && data.error ? data.error : `Ящик ответил ошибкой ${res.status}`
    throw new MailboxError('server', text)
  }
  return data
}

export interface PingResult {
  role: 'capture' | 'pull'
  hasKey: boolean
  /** Отпечаток ключа, под который ящик запечатывает сейчас; null — ключ не передан. */
  keyId: string | null
}

export async function mailboxPing(cfg: MailboxConfig, fetchImpl: FetchLike = fetch): Promise<PingResult> {
  const d = await call(cfg, 'GET', '/v1/ping', undefined, fetchImpl)
  return {
    role: d.role === 'capture' ? 'capture' : 'pull',
    hasKey: d.hasKey === true,
    keyId: typeof d.keyId === 'string' ? d.keyId : null,
  }
}

/** Передать ящику открытый ключ ПК (по нему он запечатывает записи с телефона). */
export async function mailboxPutKey(cfg: MailboxConfig, publicKey: string, fetchImpl: FetchLike = fetch): Promise<void> {
  await call(cfg, 'PUT', '/v1/pubkey', { pub: publicKey }, fetchImpl)
}

/**
 * Порция записей из ящика (до 10), идущих после курсора `after` (идентификатор последней просмотренной).
 */
export async function mailboxFetchPending(
  cfg: MailboxConfig,
  after = '',
  fetchImpl: FetchLike = fetch,
): Promise<PendingEntry[]> {
  const query = after ? `?after=${encodeURIComponent(after)}` : ''
  const d = await call(cfg, 'GET', `/v1/pending${query}`, undefined, fetchImpl)
  const items = Array.isArray(d.items) ? d.items : []
  const out: PendingEntry[] = []
  for (const row of items) {
    if (typeof row !== 'object' || row === null) continue
    const { id, envelope, gone } = row as { id?: unknown; envelope?: unknown; gone?: unknown }
    // Негодный конверт не выбрасывается: курсор должен пройти через него, а решение — за вызывающим.
    if (typeof id === 'string') out.push({ id, envelope: parseEnvelope(envelope), ...(gone === true ? { gone: true } : {}) })
  }
  return out
}

export async function mailboxDelete(cfg: MailboxConfig, id: string, fetchImpl: FetchLike = fetch): Promise<void> {
  await call(cfg, 'DELETE', `/v1/pending/${encodeURIComponent(id)}`, undefined, fetchImpl)
}
