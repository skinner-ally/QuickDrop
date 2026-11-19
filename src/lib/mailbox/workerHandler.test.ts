import { describe, expect, it } from 'vitest'
import { generateMailboxKeyPair, keyIdOf, openEnvelope, parseEnvelope } from './seal'
import { DROP_MAX_BYTES, ENTRY_TTL_SECONDS, handleRequest, KEY_PREFIX, messageFromQuery, PENDING_BATCH, PUBKEY_KEY } from './workerHandler'
import { CAPTURE, PULL, URL_BASE, fetchTo, makeEnv, memoryKv, phoneDrop } from '../../test/mailboxKit'

const asJson = async (r: Response) => (await r.json()) as Record<string, any>

function authed(token: string, method: string, path: string, body?: unknown): Request {
  return new Request(`${URL_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function ready() {
  const kv = memoryKv()
  const env = makeEnv(kv)
  const pair = await generateMailboxKeyPair()
  const res = await handleRequest(authed(PULL, 'PUT', '/v1/pubkey', { pub: pair.publicKey }), env)
  expect(res.status).toBe(200)
  return { kv, env, pair }
}

describe('ящик: доступ', () => {
  it('без токенов в окружении отвечает 503', async () => {
    const res = await handleRequest(authed(CAPTURE, 'GET', '/v1/ping'), { MAILBOX: memoryKv() })
    expect(res.status).toBe(503)
  })

  it('короткий токен в окружении считается ненастроенным', async () => {
    const res = await handleRequest(authed('short', 'GET', '/v1/ping'), { MAILBOX: memoryKv(), CAPTURE_TOKEN: 'short', PULL_TOKEN: 'short' })
    expect(res.status).toBe(503)
  })

  it('без заголовка и с неверным токеном — 401', async () => {
    const env = makeEnv()
    expect((await handleRequest(new Request(`${URL_BASE}/v1/ping`), env)).status).toBe(401)
    expect((await handleRequest(authed('x'.repeat(43), 'GET', '/v1/ping'), env)).status).toBe(401)
  })

  it('ping называет роль и сообщает, передан ли ключ', async () => {
    const env = makeEnv()
    expect(await asJson(await handleRequest(authed(CAPTURE, 'GET', '/v1/ping'), env))).toEqual({ ok: true, role: 'capture', hasKey: false, keyId: null })
    const { env: env2, pair } = await ready()
    expect(await asJson(await handleRequest(authed(PULL, 'GET', '/v1/ping'), env2))).toEqual({
      ok: true,
      role: 'pull',
      hasKey: true,
      keyId: await keyIdOf(pair.publicKey),
    })
  })

  it('одинаковые токены телефона и ПК — ящик отказывается работать', async () => {
    const same = 's'.repeat(43)
    const env = { MAILBOX: memoryKv(), CAPTURE_TOKEN: same, PULL_TOKEN: same }
    const res = await handleRequest(authed(same, 'GET', '/v1/ping'), env)
    expect(res.status).toBe(503)
    expect((await asJson(res)).error).toContain('совпадают')
  })

  it('токен телефона не читает, не удаляет и не меняет ключ', async () => {
    const { env } = await ready()
    for (const [method, path, body] of [
      ['GET', '/v1/pending', undefined],
      ['DELETE', '/v1/pending/m:000000000000001-aaaaaaaa', undefined],
      ['PUT', '/v1/pubkey', { pub: 'x' }],
    ] as const) {
      expect((await handleRequest(authed(CAPTURE, method, path, body), env)).status).toBe(403)
    }
  })

  it('токен ПК не кладёт записи', async () => {
    const { env } = await ready()
    const res = await handleRequest(authed(PULL, 'POST', '/v1/drop', { v: 1, kind: 'link', url: 'https://a.ru' }), env)
    expect(res.status).toBe(403)
  })

  it('предварительный запрос CORS отвечает без токена', async () => {
    const res = await handleRequest(new Request(`${URL_BASE}/v1/pending`, { method: 'OPTIONS' }), makeEnv())
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-headers')).toContain('authorization')
  })
})

describe('ящик: приём записи', () => {
  it('до передачи ключа ПК отказывает (409), ничего не сохраняя', async () => {
    const kv = memoryKv()
    const res = await phoneDrop(fetchTo(makeEnv(kv)), { v: 1, kind: 'link', url: 'https://a.ru' })
    expect(res.status).toBe(409)
    expect(kv.map.size).toBe(0)
  })

  it('кладёт только шифротекст: открытого содержимого в хранилище нет', async () => {
    const { kv, env, pair } = await ready()
    const res = await phoneDrop(fetchTo(env), { v: 1, kind: 'selection', text: 'особо секретная мысль' })
    expect(res.status).toBe(200)
    const stored = [...kv.map.entries()].filter(([k]) => k.startsWith(KEY_PREFIX))
    expect(stored).toHaveLength(1)
    expect(stored[0]![1]).not.toContain('секретная')
    const env1 = parseEnvelope(JSON.parse(stored[0]![1]))!
    const plain = JSON.parse(new TextDecoder().decode(await openEnvelope(pair.privateKey, env1)))
    expect(plain).toEqual({ v: 1, kind: 'selection', text: 'особо секретная мысль' })
  })

  it('запись получает срок жизни 30 суток', async () => {
    const { kv, env } = await ready()
    const ttls: Array<number | undefined> = []
    const spy = { ...kv, put: async (k: string, v: string, o?: { expirationTtl?: number }) => { ttls.push(o?.expirationTtl); return kv.put(k, v, o) } }
    await phoneDrop(fetchTo({ ...env, MAILBOX: spy }), { v: 1, kind: 'link', url: 'https://a.ru' })
    expect(ttls).toEqual([ENTRY_TTL_SECONDS])
  })

  it.each([
    ['не объект', [1, 2]],
    ['чужая версия', { v: 2, kind: 'link', url: 'https://a.ru' }],
    ['чужой kind', { v: 1, kind: 'image' }],
    // то, что приложение на ПК выбросило бы как негодное, ящик отвергает сразу: телефон должен узнать об ошибке
    ['страница без адреса', { v: 1, kind: 'page' }],
    ['пустая заметка', { v: 1, kind: 'selection', text: '   ' }],
    ['чужая схема в адресе', { v: 1, kind: 'link', url: 'javascript:alert(1)' }],
    ['файловый адрес', { v: 1, kind: 'link', url: 'file:///etc/passwd' }],
    ['слишком длинная заметка', { v: 1, kind: 'selection', text: 'a'.repeat(500_001) }],
  ])('отвергает: %s', async (_name, body) => {
    const { env, kv } = await ready()
    const res = await phoneDrop(fetchTo(env), body)
    expect(res.status).toBe(400)
    expect((await asJson(res)).error).toEqual(expect.any(String))
    expect([...kv.map.keys()].some((k) => k.startsWith(KEY_PREFIX))).toBe(false)
  })

  it('длинная заметка в пределе (500 000 знаков, кириллица) принимается', async () => {
    const { env } = await ready()
    const res = await phoneDrop(fetchTo(env), { v: 1, kind: 'selection', text: 'ж'.repeat(500_000) })
    expect(res.status).toBe(200)
  })

  it('лишние поля отбрасываются: в ящик ложится только разобранное сообщение', async () => {
    const { kv, env, pair } = await ready()
    await phoneDrop(fetchTo(env), { v: 1, kind: 'link', url: 'https://a.ru/x', evil: '<script>', title: 'T' })
    const stored = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    const plain = JSON.parse(new TextDecoder().decode(await openEnvelope(pair.privateKey, parseEnvelope(JSON.parse(stored))!)))
    expect(plain).toEqual({ v: 1, kind: 'link', url: 'https://a.ru/x', title: 'T' })
  })

  it('конверт несёт отпечаток ключа ПК', async () => {
    const { kv, env, pair } = await ready()
    await phoneDrop(fetchTo(env), { v: 1, kind: 'link', url: 'https://a.ru' })
    const stored = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    expect(parseEnvelope(JSON.parse(stored))!.kid).toBe(await keyIdOf(pair.publicKey))
  })

  it('не JSON — 400, слишком большое — 413', async () => {
    const { env } = await ready()
    const bad = await handleRequest(new Request(`${URL_BASE}/v1/drop`, { method: 'POST', headers: { authorization: `Bearer ${CAPTURE}` }, body: '{oops' }), env)
    expect(bad.status).toBe(400)
    const big = await phoneDrop(fetchTo(env), { v: 1, kind: 'selection', text: 'a'.repeat(DROP_MAX_BYTES + 10) })
    expect(big.status).toBe(413)
  })
})

describe('ящик: токен в запасном заголовке X-QD-Token (iOS может не отправлять Authorization)', () => {
  const withHeader = (name: string, value: string, method: string, path: string, body?: unknown) =>
    new Request(`${URL_BASE}${path}`, {
      method,
      headers: { [name]: value, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  it('POST с токеном телефона в X-QD-Token (без «Bearer») принимается', async () => {
    const { env } = await ready()
    const res = await handleRequest(withHeader('x-qd-token', CAPTURE, 'POST', '/v1/drop', { v: 1, kind: 'selection', text: 'с iPhone' }), env)
    expect(res.status).toBe(200)
  })

  it('«Bearer » перед токеном в X-QD-Token тоже допустим', async () => {
    const { env } = await ready()
    const res = await handleRequest(withHeader('X-QD-Token', `Bearer ${CAPTURE}`, 'GET', '/v1/drop?text=x'), env)
    expect(res.status).toBe(200)
  })

  it('чужой токен или лишние символы — 401; роли те же: токен ПК не кладёт, токен телефона не читает', async () => {
    const { env } = await ready()
    expect((await handleRequest(withHeader('x-qd-token', 'z'.repeat(43), 'GET', '/v1/ping'), env)).status).toBe(401)
    expect((await handleRequest(withHeader('x-qd-token', `${CAPTURE}x`, 'GET', '/v1/ping'), env)).status).toBe(401)
    expect((await handleRequest(withHeader('x-qd-token', PULL, 'GET', '/v1/drop?text=x'), env)).status).toBe(403)
    expect((await handleRequest(withHeader('x-qd-token', CAPTURE, 'GET', '/v1/pending'), env)).status).toBe(403)
  })

  it('верный Authorization приоритетнее ошибочного X-QD-Token', async () => {
    const { env } = await ready()
    const req = new Request(`${URL_BASE}/v1/ping`, { headers: { authorization: `Bearer ${CAPTURE}`, 'x-qd-token': 'garbage' } })
    expect((await asJson(await handleRequest(req, env))).role).toBe('capture')
  })

  it('CORS разрешает запасной заголовок', async () => {
    const res = await handleRequest(new Request(`${URL_BASE}/v1/pending`, { method: 'OPTIONS' }), makeEnv())
    expect(res.headers.get('access-control-allow-headers')).toContain('x-qd-token')
  })
})

describe('ящик: токен в теле запроса (без заголовков, для «Быстрых команд» iOS)', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${URL_BASE}/v1/drop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })

  it('POST без единого заголовка авторизации: токен в поле token — запись принята и токена в ней нет', async () => {
    const { kv, env, pair } = await ready()
    const res = await handleRequest(post({ v: 1, kind: 'selection', text: 'без заголовков', token: CAPTURE }), env)
    expect(res.status).toBe(200)
    const raw = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    const plain = JSON.parse(new TextDecoder().decode(await openEnvelope(pair.privateKey, parseEnvelope(JSON.parse(raw))!)))
    expect(plain).toEqual({ v: 1, kind: 'selection', text: 'без заголовков' }) // токен в ящик не попадает
    expect(raw).not.toContain(CAPTURE)
  })

  it('неверный токен в теле — 401, запись не сохраняется', async () => {
    const { kv, env } = await ready()
    expect((await handleRequest(post({ v: 1, kind: 'selection', text: 'x', token: 'z'.repeat(43) }), env)).status).toBe(401)
    expect((await handleRequest(post({ v: 1, kind: 'selection', text: 'x' }), env)).status).toBe(401)
    expect([...kv.map.keys()].some((k) => k.startsWith(KEY_PREFIX))).toBe(false)
  })

  it('токен ПК в теле не даёт права класть записи (403), а токен телефона в теле ничего не читает', async () => {
    const { env } = await ready()
    expect((await handleRequest(post({ v: 1, kind: 'selection', text: 'x', token: PULL }), env)).status).toBe(403)
    // чтение и удаление — только заголовком: токен в теле на /v1/pending не работает
    const req = new Request(`${URL_BASE}/v1/pending`, { method: 'GET' })
    expect((await handleRequest(req, env)).status).toBe(401)
    const p = new Request(`${URL_BASE}/v1/pubkey`, { method: 'PUT', body: JSON.stringify({ pub: 'x', token: PULL }) })
    expect((await handleRequest(p, env)).status).toBe(401)
  })

  it('заголовок приоритетнее поля token', async () => {
    const { env } = await ready()
    const res = await handleRequest(post({ v: 1, kind: 'selection', text: 'x', token: 'wrong' }, { 'x-qd-token': CAPTURE }), env)
    expect(res.status).toBe(200)
  })

  it('GET: токен в адресе перед text=; токен внутри самого текста не считается', async () => {
    const { env } = await ready()
    expect((await handleRequest(new Request(`${URL_BASE}/v1/drop?token=${CAPTURE}&text=привет`), env)).status).toBe(200)
    const sneaky = new Request(`${URL_BASE}/v1/drop?text=${encodeURIComponent('a&token=' + CAPTURE)}`)
    expect((await handleRequest(sneaky, env)).status).toBe(401)
  })

  it('токен в адресе не попадает в запись', async () => {
    const { kv, env, pair } = await ready()
    await handleRequest(new Request(`${URL_BASE}/v1/drop?token=${CAPTURE}&text=ok`), env)
    const raw = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    const plain = JSON.parse(new TextDecoder().decode(await openEnvelope(pair.privateKey, parseEnvelope(JSON.parse(raw))!)))
    expect(plain).toEqual({ v: 1, kind: 'selection', text: 'ok' })
  })
})

describe('ящик: терпимость к типичным ошибкам «Быстрых команд»', () => {
  const post = (body: unknown) =>
    new Request(`${URL_BASE}/v1/drop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qd-token': CAPTURE },
      body: JSON.stringify(body),
    })

  it('v текстом «1» (поле вместо числа) принимается', async () => {
    const { kv, env, pair } = await ready()
    const res = await handleRequest(post({ v: '1', kind: 'selection', text: 'v строкой' }), env)
    expect(res.status).toBe(200)
    const raw = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    const plain = JSON.parse(new TextDecoder().decode(await openEnvelope(pair.privateKey, parseEnvelope(JSON.parse(raw))!)))
    expect(plain).toEqual({ v: 1, kind: 'selection', text: 'v строкой' })
  })

  it('v не указана и kind с пробелами и заглавными — принимается', async () => {
    const { env } = await ready()
    expect((await handleRequest(post({ kind: ' Selection ', text: 'x' }), env)).status).toBe(200)
  })

  it('серьёзные ошибки по-прежнему отвергаются: чужая версия, чужой kind, пустой текст', async () => {
    const { env } = await ready()
    expect((await handleRequest(post({ v: '2', kind: 'selection', text: 'x' }), env)).status).toBe(400)
    expect((await handleRequest(post({ v: 2, kind: 'selection', text: 'x' }), env)).status).toBe(400)
    expect((await handleRequest(post({ v: '1', kind: 'image', text: 'x' }), env)).status).toBe(400)
    expect((await handleRequest(post({ v: '1', kind: 'selection', text: '  ' }), env)).status).toBe(400)
  })
})

describe('ящик: приём записи через GET (для телефонов, где POST обрывается)', () => {
  async function stored(kv: ReturnType<typeof memoryKv>, privateKey: string) {
    const raw = [...kv.map.entries()].find(([k]) => k.startsWith(KEY_PREFIX))![1]
    return JSON.parse(new TextDecoder().decode(await openEnvelope(privateKey, parseEnvelope(JSON.parse(raw))!)))
  }

  it('заметка из адреса: кириллица, пробелы, & и = внутри текста', async () => {
    const { kv, env, pair } = await ready()
    const text = 'Купить хлеб & молоко, a=b #1 — срочно 📱'
    const res = await handleRequest(authed(CAPTURE, 'GET', `/v1/drop?kind=selection&text=${encodeURIComponent(text)}`), env)
    expect(res.status).toBe(200)
    expect(await stored(kv, pair.privateKey)).toEqual({ v: 1, kind: 'selection', text })
  })

  it('«&» в тексте без кодирования не обрывает заметку: текст — всё после «text=»', async () => {
    const { kv, env, pair } = await ready()
    const res = await handleRequest(authed(CAPTURE, 'GET', '/v1/drop?text=молоко & хлеб'), env)
    expect(res.status).toBe(200)
    expect(await stored(kv, pair.privateKey)).toEqual({ v: 1, kind: 'selection', text: 'молоко & хлеб' })
  })

  it('«%» без кода в тексте не ломает разбор', async () => {
    const { kv, env, pair } = await ready()
    const res = await handleRequest(authed(CAPTURE, 'GET', '/v1/drop?text=скидка 50% сегодня'), env)
    expect(res.status).toBe(200)
    expect((await stored(kv, pair.privateKey)).text).toBe('скидка 50% сегодня')
  })

  it('ссылка с заголовком; kind по умолчанию — link', async () => {
    const { kv, env, pair } = await ready()
    const res = await handleRequest(
      authed(CAPTURE, 'GET', `/v1/drop?title=${encodeURIComponent('Статья')}&url=${encodeURIComponent('https://a.ru/x?q=1&r=2')}`),
      env,
    )
    expect(res.status).toBe(200)
    expect(await stored(kv, pair.privateKey)).toEqual({ v: 1, kind: 'link', url: 'https://a.ru/x?q=1&r=2', title: 'Статья' })
  })

  it('без текста и адреса — 400 с понятной причиной; ничего не сохраняется', async () => {
    const { kv, env } = await ready()
    const res = await handleRequest(authed(CAPTURE, 'GET', '/v1/drop?kind=selection'), env)
    expect(res.status).toBe(400)
    expect((await asJson(res)).error).toContain('текст')
    expect([...kv.map.keys()].some((k) => k.startsWith(KEY_PREFIX))).toBe(false)
  })

  it('без токена — 401, токеном ПК — 403: права те же, что у POST', async () => {
    const { kv, env } = await ready()
    expect((await handleRequest(new Request(`${URL_BASE}/v1/drop?text=x`), env)).status).toBe(401)
    expect((await handleRequest(authed(PULL, 'GET', '/v1/drop?text=x'), env)).status).toBe(403)
    expect([...kv.map.keys()].some((k) => k.startsWith(KEY_PREFIX))).toBe(false)
  })

  it('ключ ПК не передан — 409, как у POST', async () => {
    const res = await handleRequest(authed(CAPTURE, 'GET', '/v1/drop?text=x'), makeEnv())
    expect(res.status).toBe(409)
  })

  it('messageFromQuery: разбор', () => {
    expect(messageFromQuery('?kind=page&url=https%3A%2F%2Fa.ru')).toEqual({ v: 1, kind: 'page', url: 'https://a.ru' })
    expect(messageFromQuery('text=a+b')).toEqual({ v: 1, kind: 'selection', text: 'a b' })
    expect(messageFromQuery('')).toEqual({ v: 1 })
  })
})

describe('ящик: выдача и удаление', () => {
  it('отдаёт записи по порядку приёма, порциями, и идёт по курсору', async () => {
    const { env } = await ready()
    const f = fetchTo(env)
    for (let i = 0; i < PENDING_BATCH + 3; i++) await phoneDrop(f, { v: 1, kind: 'link', url: `https://a.ru/${i}` })
    const first = (await asJson(await handleRequest(authed(PULL, 'GET', '/v1/pending'), env))).items as Array<{ id: string }>
    expect(first).toHaveLength(PENDING_BATCH)
    const ids = first.map((r) => r.id)
    expect([...ids].sort()).toEqual(ids)
    const second = (await asJson(await handleRequest(authed(PULL, 'GET', `/v1/pending?after=${encodeURIComponent(ids.at(-1)!)}`), env))).items as unknown[]
    expect(second).toHaveLength(3)
  })

  it('ключ в списке, а значения уже нет (отставание KV) — строка gone, а не пропуск', async () => {
    const { kv, env } = await ready()
    const ghost = 'm:000000000001000-bbbbbbbb'
    kv.map.set(ghost, 'x')
    const stale = { ...kv, get: async (k: string) => (k === ghost ? null : kv.get(k)) }
    const res = await handleRequest(authed(PULL, 'GET', '/v1/pending'), { ...env, MAILBOX: stale })
    expect((await asJson(res)).items).toEqual([{ id: ghost, gone: true }])
  })

  it('испорченный путь удаления — 400, а не 500', async () => {
    const { env } = await ready()
    const res = await handleRequest(authed(PULL, 'DELETE', '/v1/pending/%E0%A4%A'), env)
    expect(res.status).toBe(400)
  })

  it('курсор негодной формы отвергается', async () => {
    const { env } = await ready()
    expect((await handleRequest(authed(PULL, 'GET', '/v1/pending?after=../../x'), env)).status).toBe(400)
  })

  it('удаляет запись по идентификатору и не принимает чужие ключи KV', async () => {
    const { kv, env } = await ready()
    await phoneDrop(fetchTo(env), { v: 1, kind: 'link', url: 'https://a.ru' })
    const id = [...kv.map.keys()].find((k) => k.startsWith(KEY_PREFIX))!
    const del = await handleRequest(authed(PULL, 'DELETE', `/v1/pending/${encodeURIComponent(id)}`), env)
    expect(del.status).toBe(200)
    expect([...kv.map.keys()].some((k) => k.startsWith(KEY_PREFIX))).toBe(false)
    // ключ настроек нельзя стереть через DELETE
    const evil = await handleRequest(authed(PULL, 'DELETE', `/v1/pending/${encodeURIComponent(PUBKEY_KEY)}`), env)
    expect(evil.status).toBe(400)
    expect(kv.map.has(PUBKEY_KEY)).toBe(true)
  })

  it('открытый ключ проверяется: мусор не сохраняется', async () => {
    const kv = memoryKv()
    const res = await handleRequest(authed(PULL, 'PUT', '/v1/pubkey', { pub: 'мусор' }), makeEnv(kv))
    expect(res.status).toBe(400)
    expect(kv.map.has(PUBKEY_KEY)).toBe(false)
  })
})
