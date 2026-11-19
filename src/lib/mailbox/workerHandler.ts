import { parseExtensionMessage } from '../extensionMessage'
import { isValidPublicKey, keyIdOf, sealFor } from './seal'

/**
 * Логика «почтового ящика» QuickDrop. Работает в Cloudflare Worker (точка входа — worker/src/index.ts),
 * но написана как чистая функция над Request/Response и минимальным интерфейсом KV: так её проверяют
 * обычные тесты. В приложение этот модуль не импортируется.
 *
 * Роли:
 *  - CAPTURE_TOKEN (телефон) — только POST /v1/drop: положить запись. Прочитать ничего нельзя.
 *  - PULL_TOKEN (ПК) — прочитать, удалить, задать открытый ключ.
 * Запись запечатывается открытым ключом ПК в момент приёма; в KV лежит только шифротекст.
 */

export interface KvLike {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options: { prefix: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }>
}

export interface MailboxEnv {
  MAILBOX: KvLike
  CAPTURE_TOKEN?: string
  PULL_TOKEN?: string
}

/** Запись живёт в ящике не дольше 30 суток: если ПК не забрал, она исчезает сама. */
export const ENTRY_TTL_SECONDS = 30 * 24 * 3600
/**
 * Предел тела запроса телефона: заметки и ссылки, не файлы. С запасом над пределом текста (EXT_TEXT_MAX = 500 000
 * знаков, в кириллице это до 1 МБ) и JSON-обвязкой.
 */
export const DROP_MAX_BYTES = 1_500_000
/** Сколько записей отдаётся за один запрос ПК. */
export const PENDING_BATCH = 10
/** Сколько ключей просматривается за один запрос (предел KV list — 1000). */
export const LIST_WINDOW = 1000
/** Токены короче этого считаются ненастроенными. */
export const TOKEN_MIN_LENGTH = 32

export const KEY_PREFIX = 'm:'
export const PUBKEY_KEY = 'cfg:pubkey'
const ID_RE = /^m:\d{15}-[0-9a-f]{8}$/

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-qd-token',
  'access-control-max-age': '86400',
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  })
}

const fail = (status: number, error: string) => json(status, { ok: false, error })

const encoder = new TextEncoder()

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

/** Сравнение секретов за постоянное время: сравниваются хеши одинаковой длины. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)])
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

type Role = 'capture' | 'pull'

/** Запасной заголовок для токена: iOS («Быстрые команды») может молча не отправлять Authorization. */
export const TOKEN_HEADER = 'x-qd-token'

/**
 * Токен из запроса: заголовок Authorization: Bearer … или, если его нет, X-QD-Token (само значение токена, «Bearer »
 * можно не писать). null — токена нет.
 */
function givenToken(req: Request): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')
  if (bearer) return bearer[1]!
  const alt = /^(?:Bearer\s+)?(\S+)$/i.exec((req.headers.get(TOKEN_HEADER) ?? '').trim())
  return alt ? alt[1]! : null
}

/**
 * Токен для приёма записи БЕЗ заголовков: поле token в теле POST или (до text=/url=) в адресе GET. Нужен для
 * «Быстрых команд» iOS, где заголовки не всегда доходят. Только для /v1/drop: чтение и удаление — всегда заголовком.
 */
async function dropBodyToken(req: Request): Promise<string | null> {
  try {
    if (req.method === 'GET') {
      const raw = new URL(req.url).search.slice(1)
      const m = /(^|&)(text|url)=/.exec(raw)
      const t = new URLSearchParams(m ? raw.slice(0, m.index) : raw).get('token')
      return t && /^\S+$/.test(t) ? t : null
    }
    if (req.method !== 'POST') return null
    const text = await req.clone().text()
    if (encoder.encode(text).length > DROP_MAX_BYTES) return null
    const t = (JSON.parse(text) as { token?: unknown } | null)?.token
    return typeof t === 'string' && /^\S+$/.test(t) ? t : null
  } catch {
    return null
  }
}

/** Роль по токену (заголовок, а для /v1/drop ещё и поле token); null — токена нет или он не подошёл. */
async function roleOf(req: Request, env: MailboxEnv, pathname: string): Promise<Role | null> {
  const given = givenToken(req) ?? (pathname === '/v1/drop' ? await dropBodyToken(req) : null)
  if (given === null) return null
  const pull = env.PULL_TOKEN
  const capture = env.CAPTURE_TOKEN
  // Оба сравнения выполняются всегда, чтобы время не выдавало, какой токен угадан.
  const isPull = typeof pull === 'string' && pull.length >= TOKEN_MIN_LENGTH && (await sameSecret(given, pull))
  const isCapture = typeof capture === 'string' && capture.length >= TOKEN_MIN_LENGTH && (await sameSecret(given, capture))
  if (isPull) return 'pull'
  if (isCapture) return 'capture'
  return null
}

async function readJson(req: Request, maxBytes: number): Promise<{ value: unknown } | { error: Response }> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) return { error: fail(413, 'Слишком большая запись') }
  const text = await req.text()
  if (encoder.encode(text).length > maxBytes) return { error: fail(413, 'Слишком большая запись') }
  try {
    return { value: JSON.parse(text) as unknown }
  } catch {
    return { error: fail(400, 'Тело запроса — не JSON') }
  }
}

function newEntryKey(now: number): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
  return `${KEY_PREFIX}${String(now).padStart(15, '0')}-${rand}`
}

/**
 * Сообщение из адреса запроса — для телефонов, у которых POST с телом обрывается («Быстрые команды» iOS), а GET проходит:
 *   GET /v1/drop?kind=selection&text=ТЕКСТ     или     GET /v1/drop?kind=link&url=АДРЕС[&title=…]
 * Токен — в заголовке Authorization, как у POST. Поле text или url ставится ПОСЛЕДНИМ: всё, что после «text=»,
 * считается значением целиком, поэтому «&» в самой заметке её не обрывает. kind по умолчанию: selection для text,
 * link для url.
 */
/**
 * Декодирование процентной кодировки по кускам: настоящие «%D0%BA…» раскрываются, одинокий «%» («скидка 50%»)
 * остаётся как есть и не мешает остальному тексту.
 */
function lenientDecode(s: string): string {
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      return run
    }
  })
}

export function messageFromQuery(search: string): Record<string, unknown> {
  const raw = search.startsWith('?') ? search.slice(1) : search
  const m = /(^|&)(text|url)=/.exec(raw)
  const head = new URLSearchParams(m ? raw.slice(0, m.index) : raw)
  const msg: Record<string, unknown> = { v: 1 }
  const kind = head.get('kind')
  const title = head.get('title')
  if (title) msg.title = title
  if (m) {
    const key = m[2]!
    const value = raw.slice(m.index + m[0].length)
    msg[key] = lenientDecode(value.replace(/\+/g, ' '))
    msg.kind = kind ?? (key === 'text' ? 'selection' : 'link')
  } else if (kind) {
    msg.kind = kind
  }
  return msg
}

/**
 * Поправки для ввода с телефона: в «Быстрых командах» поле легко оказывается текстом вместо числа, а регистр и пробелы
 * в kind случайны. Версия v не указана или «1» → 1; kind приводится к нижнему регистру без пробелов. Остальное — как есть:
 * серьёзные ошибки (чужой kind, пустой текст, не тот адрес) по-прежнему отвергает parseExtensionMessage.
 */
export function lenientPhoneMessage(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  if (out.v === undefined || out.v === '1' || out.v === ' 1') out.v = 1
  if (typeof out.kind === 'string') out.kind = out.kind.trim().toLowerCase()
  return out
}

async function drop(req: Request, env: MailboxEnv, now: number): Promise<Response> {
  let value: unknown
  if (req.method === 'GET') {
    // Адрес запроса ограничен самой платформой; запись длиннее — только через POST.
    value = messageFromQuery(new URL(req.url).search)
  } else {
    const body = await readJson(req, DROP_MAX_BYTES)
    if ('error' in body) return body.error
    value = lenientPhoneMessage(body.value)
  }
  // Та же проверка, что и в приложении: иначе телефон получил бы 200, а ПК потом выбросил бы запись как негодную.
  let msg: ReturnType<typeof parseExtensionMessage>
  try {
    msg = parseExtensionMessage(value)
  } catch (e) {
    return fail(400, `${e instanceof Error ? e.message : 'Запись не годится'}. Ожидается: v=1, kind (page, link или selection), url, text`)
  }
  const pub = await env.MAILBOX.get(PUBKEY_KEY)
  if (!pub) return fail(409, 'Ключ ПК ещё не передан: подключите ящик в настройках QuickDrop')
  const envelope = await sealFor(pub, encoder.encode(JSON.stringify(msg)))
  const id = newEntryKey(now)
  await env.MAILBOX.put(id, JSON.stringify(envelope), { expirationTtl: ENTRY_TTL_SECONDS })
  return json(200, { ok: true })
}

async function pending(env: MailboxEnv, after: string): Promise<Response> {
  if (after && !ID_RE.test(after)) return fail(400, 'Неверный курсор')
  // Ключи отсортированы по времени записи. «После курсора» — чтобы нечитаемая запись в начале очереди
  // (например, запечатанная прежним ключом) не загораживала новые.
  const { keys: all } = await env.MAILBOX.list({ prefix: KEY_PREFIX, limit: LIST_WINDOW })
  const keys = all.filter((k) => k.name > after).slice(0, PENDING_BATCH)
  const rows = await Promise.all(
    keys.map(async ({ name }) => {
      const raw = await env.MAILBOX.get(name)
      // Список KV отстаёт от удалений: ключ ещё виден, а значения уже нет. Строка остаётся (gone), чтобы
      // курсор ПК прошёл через неё и не принял «пустую порцию» за конец очереди.
      if (raw === null) return { id: name, gone: true }
      try {
        return { id: name, envelope: JSON.parse(raw) as unknown }
      } catch {
        return { id: name, envelope: null }
      }
    }),
  )
  return json(200, { ok: true, items: rows })
}

async function remove(rawId: string, env: MailboxEnv): Promise<Response> {
  let id: string
  try {
    id = decodeURIComponent(rawId)
  } catch {
    return fail(400, 'Неверный идентификатор')
  }
  if (!ID_RE.test(id)) return fail(400, 'Неверный идентификатор')
  await env.MAILBOX.delete(id)
  return json(200, { ok: true })
}

async function putKey(req: Request, env: MailboxEnv): Promise<Response> {
  const body = await readJson(req, 1024)
  if ('error' in body) return body.error
  const pub = (body.value as { pub?: unknown } | null)?.pub
  if (!(await isValidPublicKey(pub))) return fail(400, 'Открытый ключ не годится')
  await env.MAILBOX.put(PUBKEY_KEY, pub as string)
  return json(200, { ok: true })
}

/** Главная функция Worker: маршрут → проверка роли → действие. Не бросает, кроме сбоев самого KV. */
export async function handleRequest(req: Request, env: MailboxEnv, now: number = Date.now()): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })

  const { pathname } = new URL(req.url)
  const configured =
    (env.CAPTURE_TOKEN?.length ?? 0) >= TOKEN_MIN_LENGTH && (env.PULL_TOKEN?.length ?? 0) >= TOKEN_MIN_LENGTH
  if (!configured) return fail(503, 'Ящик не настроен: не заданы токены')
  // Одинаковые токены стёрли бы разделение ролей: токен телефона получил бы права ПК.
  if (env.CAPTURE_TOKEN === env.PULL_TOKEN) return fail(503, 'Ящик настроен неверно: токены телефона и ПК совпадают')

  const role = await roleOf(req, env, pathname)
  if (!role) return fail(401, 'Неверный токен')

  if (pathname === '/v1/ping' && req.method === 'GET') {
    const pub = await env.MAILBOX.get(PUBKEY_KEY)
    // keyId — отпечаток ключа, под который ящик запечатывает сейчас: ПК сверяет его со своим.
    return json(200, { ok: true, role, hasKey: pub !== null, keyId: pub === null ? null : await keyIdOf(pub) })
  }
  if (pathname === '/v1/drop' && (req.method === 'POST' || req.method === 'GET')) {
    return role === 'capture' ? drop(req, env, now) : fail(403, 'Для приёма записей нужен токен телефона')
  }
  if (role !== 'pull') return fail(403, 'Недостаточно прав')

  if (pathname === '/v1/pending' && req.method === 'GET') {
    return pending(env, new URL(req.url).searchParams.get('after') ?? '')
  }
  if (pathname === '/v1/pubkey' && req.method === 'PUT') return putKey(req, env)
  const del = /^\/v1\/pending\/(.+)$/.exec(pathname)
  if (del && req.method === 'DELETE') return remove(del[1]!, env)

  return fail(404, 'Не найдено')
}
