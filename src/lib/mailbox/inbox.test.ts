import { describe, expect, it, vi } from 'vitest'
import type { Item, NewItemInput } from '@/types'
import {
  isMailboxToken,
  mailboxDelete,
  mailboxFetchPending,
  mailboxPing,
  mailboxPutKey,
  mailboxUrlError,
  normalizeMailboxUrl,
  MailboxError,
} from './client'
import {
  createSeenStore,
  drainMailbox,
  isMailboxReady,
  KEY_BROKEN_ERROR,
  KEY_MISMATCH_ERROR,
  MAX_BATCHES,
  receivedText,
  type MailboxDeps,
  type MailboxSettings,
} from './inbox'
import { phoneMessageToInput } from './phoneMessage'
import { generateMailboxKeyPair, keyIdOf, sealFor, type MailboxKeyPair } from './seal'
import { CAPTURE, PULL, URL_BASE, fetchTo, makeEnv, memoryKv, phoneDrop, type MemoryKv } from '../../test/mailboxKit'

interface World {
  kv: MemoryKv
  pair: MailboxKeyPair
  settings: MailboxSettings
  created: NewItemInput[]
  deps: MailboxDeps
  fetchImpl: ReturnType<typeof fetchTo>
}

/** ПК с ключом, подключённый к настоящему обработчику ящика; база — массив. */
async function world(over: Partial<MailboxSettings> = {}, existingUrls: string[] = []): Promise<World> {
  const kv = memoryKv()
  const env = makeEnv(kv)
  const fetchImpl = fetchTo(env)
  const pair = await generateMailboxKeyPair()
  const cfg = { url: URL_BASE, token: PULL }
  await mailboxPutKey(cfg, pair.publicKey, fetchImpl)
  const settings: MailboxSettings = { mailboxEnabled: true, mailboxUrl: URL_BASE, mailboxToken: PULL, mailboxKey: pair.privateKey, ...over }
  const created: NewItemInput[] = []
  const deps: MailboxDeps = {
    getSettings: async () => ({ ...settings }),
    ping: (c) => mailboxPing(c, fetchImpl),
    fetchPending: (c, after) => mailboxFetchPending(c, after, fetchImpl),
    deleteEntry: (c, id) => mailboxDelete(c, id, fetchImpl),
    createAndEnrich: async (input) => {
      created.push(input)
      return { id: `item-${created.length}`, ...input } as unknown as Item
    },
    findDuplicateLink: async (url) => (existingUrls.includes(url) ? ({ id: 'old' } as Item) : undefined),
    seen: createSeenStore(undefined),
  }
  return { kv, pair, settings, created, deps, fetchImpl }
}

const pendingCount = (kv: MemoryKv) => [...kv.map.keys()].filter((k) => k.startsWith('m:')).length

describe('приём с телефона: сквозной путь', () => {
  it('ссылка и заметка доходят до базы во «Входящих» с источником share, ящик пустеет', async () => {
    const w = await world()
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: 'https://example.com/a', title: 'Статья' })
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'Купить молоко' })
    expect(pendingCount(w.kv)).toBe(2)

    const report = await drainMailbox(w.deps)

    expect(report).toMatchObject({ idle: false, saved: 2, duplicates: 0, rejected: 0, unreadable: 0 })
    expect(report.error).toBeUndefined()
    expect(w.created).toHaveLength(2)
    expect(w.created[0]).toMatchObject({ type: 'link', url: 'https://example.com/a', title: 'Статья', status: 'inbox', source: 'share' })
    expect(w.created[1]).toMatchObject({ type: 'text', content: 'Купить молоко', status: 'inbox', source: 'share' })
    expect(pendingCount(w.kv)).toBe(0)
  })

  it('больше одной порции: забирает всё', async () => {
    const w = await world()
    for (let i = 0; i < 25; i++) await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: `https://example.com/${i}` })
    const report = await drainMailbox(w.deps)
    expect(report.saved).toBe(25)
    expect(pendingCount(w.kv)).toBe(0)
    expect(MAX_BATCHES * 10).toBeGreaterThanOrEqual(25)
  })

  it('ссылка, которая уже есть в базе, не дублируется, но из ящика убирается', async () => {
    const w = await world({}, ['https://example.com/dup'])
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: 'https://example.com/dup' })
    const report = await drainMailbox(w.deps)
    expect(report).toMatchObject({ saved: 0, duplicates: 1 })
    expect(w.created).toHaveLength(0)
    expect(pendingCount(w.kv)).toBe(0)
  })

  it('выключенный или ненастроенный приём не обращается к ящику', async () => {
    for (const over of [{ mailboxEnabled: false }, { mailboxUrl: '' }, { mailboxToken: '' }, { mailboxKey: '' }]) {
      const w = await world(over)
      const fetchPending = vi.fn(w.deps.fetchPending)
      const report = await drainMailbox({ ...w.deps, fetchPending })
      expect(report.idle).toBe(true)
      expect(fetchPending).not.toHaveBeenCalled()
    }
  })

  it('остаток под прежним ключом убирается из ящика и не мешает следующим', async () => {
    const w = await world()
    const old = await generateMailboxKeyPair()
    // записи под прежним ключом стоят первыми в очереди (много: больше, чем влезает в проход без их удаления)
    for (let i = 0; i < 25; i++) {
      w.kv.map.set(`m:00000000000${String(i).padStart(4, '0')}-aaaaaaaa`, JSON.stringify(await sealFor(old.publicKey, new TextEncoder().encode('{"v":1,"kind":"link","url":"https://x.ru"}'))))
    }
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: 'https://example.com/mine' })
    const report = await drainMailbox(w.deps)
    expect(report).toMatchObject({ saved: 1, discarded: 25, unreadable: 0 })
    expect(w.created[0]).toMatchObject({ url: 'https://example.com/mine' })
    expect(pendingCount(w.kv)).toBe(0)
  })

  it('запись без отпечатка, которая не открылась, остаётся в ящике (не удаляется)', async () => {
    const w = await world()
    const old = await generateMailboxKeyPair()
    const env = await sealFor(old.publicKey, new TextEncoder().encode('{"v":1,"kind":"selection","text":"x"}'))
    delete env.kid
    w.kv.map.set('m:000000000000001-aaaaaaaa', JSON.stringify(env))
    const report = await drainMailbox(w.deps)
    expect(report).toMatchObject({ saved: 0, unreadable: 1, discarded: 0 })
    expect(pendingCount(w.kv)).toBe(1)
  })

  it('ящик запечатывает под чужой ключ (подмена): ничего не удаляется, не сохраняется, ошибка понятна', async () => {
    const w = await world()
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'ещё моя' })
    const attacker = await generateMailboxKeyPair()
    await mailboxPutKey({ url: URL_BASE, token: PULL }, attacker.publicKey, w.fetchImpl)
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'под ключ злоумышленника' })
    const report = await drainMailbox(w.deps)
    expect(report.error).toBe(KEY_MISMATCH_ERROR)
    expect(report).toMatchObject({ saved: 0, discarded: 0 })
    expect(pendingCount(w.kv)).toBe(2) // ничего не стёрто, пока человек не разобрался
  })

  it('ключ ещё не передан ящику — та же ошибка, а не молчание', async () => {
    const w = await world()
    w.kv.map.delete('cfg:pubkey')
    expect((await drainMailbox(w.deps)).error).toBe(KEY_MISMATCH_ERROR)
  })

  it('повреждённый ключ в настройках — понятная ошибка', async () => {
    const w = await world({ mailboxKey: '{"kty":"oops"}' })
    expect((await drainMailbox(w.deps)).error).toBe(KEY_BROKEN_ERROR)
  })

  it('выключение приёма посреди прохода останавливает его до следующей порции', async () => {
    const w = await world()
    for (let i = 0; i < 15; i++) await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: `https://example.com/${i}` })
    const report = await drainMailbox({
      ...w.deps,
      createAndEnrich: async (input) => {
        w.settings.mailboxEnabled = false // пользователь выключил приём
        return w.deps.createAndEnrich(input)
      },
    })
    expect(report.saved).toBe(10) // порция, начатая до выключения, доделана; вторая не начата
    expect(pendingCount(w.kv)).toBe(5)
  })

  it('смена адреса посреди прохода тоже останавливает его', async () => {
    const w = await world()
    for (let i = 0; i < 15; i++) await phoneDrop(w.fetchImpl, { v: 1, kind: 'link', url: `https://example.com/${i}` })
    const report = await drainMailbox({
      ...w.deps,
      createAndEnrich: async (input) => {
        w.settings.mailboxUrl = 'https://other.example.workers.dev'
        return w.deps.createAndEnrich(input)
      },
    })
    expect(report.saved).toBe(10)
  })

  it('отставший список KV: ключ уже без значения — курсор проходит дальше и находит новые записи', async () => {
    const w = await world()
    // десять «призраков» (ключ в списке есть, значения нет) стоят перед настоящей записью
    const kvStale = {
      ...w.kv,
      list: async (o: { prefix: string; limit?: number }) => {
        const real = await w.kv.list(o)
        const ghosts = Array.from({ length: 10 }, (_, i) => ({ name: `m:${String(1000 + i).padStart(15, '0')}-bbbbbbbb` }))
        return { keys: [...ghosts, ...real.keys] }
      },
    }
    await phoneDrop(fetchTo(makeEnv(w.kv)), { v: 1, kind: 'selection', text: 'настоящая' })
    const fetchImpl = fetchTo({ ...makeEnv(w.kv), MAILBOX: kvStale })
    const report = await drainMailbox({ ...w.deps, fetchPending: (c, after) => mailboxFetchPending(c, after, fetchImpl) })
    expect(report.saved).toBe(1)
  })

  it('открытая, но негодная запись (не наш формат) выбрасывается из ящика', async () => {
    const w = await world()
    w.kv.map.set('m:000000000000002-bbbbbbbb', JSON.stringify(await sealFor(w.pair.publicKey, new TextEncoder().encode('{"v":1,"kind":"link","url":"javascript:alert(1)"}'))))
    w.kv.map.set('m:000000000000003-cccccccc', JSON.stringify(await sealFor(w.pair.publicKey, new TextEncoder().encode('не json'))))
    const report = await drainMailbox(w.deps)
    expect(report).toMatchObject({ saved: 0, rejected: 2 })
    expect(pendingCount(w.kv)).toBe(0)
  })

  it('повреждённый конверт не ломает приём и остаётся нечитаемым', async () => {
    const w = await world()
    w.kv.map.set('m:000000000000004-dddddddd', '{"v":9}')
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'жив' })
    const report = await drainMailbox(w.deps)
    expect(report).toMatchObject({ saved: 1, unreadable: 1 })
  })

  it('сбой базы останавливает приём и ничего не теряет', async () => {
    const w = await world()
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'первая' })
    const report = await drainMailbox({ ...w.deps, createAndEnrich: async () => { throw new Error('диск переполнен') } })
    expect(report.saved).toBe(0)
    expect(report.error).toContain('диск переполнен')
    expect(pendingCount(w.kv)).toBe(1)
    // после починки запись принимается
    expect((await drainMailbox(w.deps)).saved).toBe(1)
  })

  it('если удалить из ящика не вышло, повторная доставка не создаёт дубль', async () => {
    const w = await world()
    await phoneDrop(w.fetchImpl, { v: 1, kind: 'selection', text: 'одна' })
    const flaky = { ...w.deps, deleteEntry: async () => { throw new MailboxError('network', 'нет сети') } }
    expect((await drainMailbox(flaky)).saved).toBe(1)
    expect(pendingCount(w.kv)).toBe(1)
    const again = await drainMailbox(w.deps)
    expect(again.saved).toBe(0)
    expect(w.created).toHaveLength(1)
    expect(pendingCount(w.kv)).toBe(0)
  })

  it('неверный токен ПК — понятная ошибка, а не падение', async () => {
    const w = await world({ mailboxToken: 'x'.repeat(43) })
    const report = await drainMailbox(w.deps)
    expect(report.error).toContain('токен')
    expect(report.saved).toBe(0)
  })
})

describe('клиент ящика', () => {
  it('проверка адреса: https, localhost по http, без логина', () => {
    expect(mailboxUrlError('https://a.workers.dev')).toBeNull()
    expect(mailboxUrlError('http://127.0.0.1:8787')).toBeNull()
    expect(mailboxUrlError('http://localhost:8787')).toBeNull()
    expect(mailboxUrlError('http://a.workers.dev')).toContain('https')
    expect(mailboxUrlError('https://u:p@a.workers.dev')).toContain('логина')
    expect(mailboxUrlError('')).toContain('Укажите')
    expect(mailboxUrlError('не адрес')).toContain('не адрес')
  })

  it('адрес сводится к origin', () => {
    expect(normalizeMailboxUrl(' https://a.workers.dev/v1/drop/?x=1 ')).toBe('https://a.workers.dev')
  })

  it('токен: 32–128 символов base64url', () => {
    expect(isMailboxToken('a'.repeat(32))).toBe(true)
    expect(isMailboxToken('a'.repeat(31))).toBe(false)
    expect(isMailboxToken('a b'.repeat(20))).toBe(false)
    expect(isMailboxToken(undefined)).toBe(false)
  })

  it('ping по токену ПК и по токену телефона', async () => {
    const w = await world()
    const keyId = await keyIdOf(w.pair.publicKey)
    expect(await mailboxPing({ url: URL_BASE, token: PULL }, w.fetchImpl)).toEqual({ role: 'pull', hasKey: true, keyId })
    expect(await mailboxPing({ url: URL_BASE, token: CAPTURE }, w.fetchImpl)).toEqual({ role: 'capture', hasKey: true, keyId })
  })

  it('сеть недоступна → ошибка вида network, токен в тексте не светится', async () => {
    const down = async () => { throw new TypeError('fetch failed') }
    const err = await mailboxPing({ url: URL_BASE, token: PULL }, down).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MailboxError)
    expect((err as MailboxError).kind).toBe('network')
    expect((err as MailboxError).message).not.toContain(PULL)
  })

  it('не наш сервер (ответ не JSON) — ошибка server с кодом', async () => {
    const html = async () => new Response('<html>', { status: 502 })
    const err = (await mailboxPing({ url: URL_BASE, token: PULL }, html).catch((e: unknown) => e)) as MailboxError
    expect(err.kind).toBe('server')
    expect(err.message).toContain('502')
  })

  it('неверная настройка отвергается до сети', async () => {
    const fetchImpl = vi.fn()
    const err = (await mailboxPing({ url: 'http://evil.example', token: PULL }, fetchImpl).catch((e: unknown) => e)) as MailboxError
    expect(err.kind).toBe('config')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('разное', () => {
  it('сообщение телефона разбирается как сообщение расширения, источник — share', () => {
    expect(phoneMessageToInput({ v: 1, kind: 'page', url: 'https://a.ru/x', title: 'T' })).toMatchObject({ type: 'link', source: 'share', status: 'inbox' })
    expect(() => phoneMessageToInput({ v: 1, kind: 'link', url: 'file:///etc/passwd' })).toThrow()
    expect(() => phoneMessageToInput({ v: 1, kind: 'selection', text: '   ' })).toThrow()
  })

  it('isMailboxReady требует всё', async () => {
    const w = await world()
    expect(isMailboxReady(w.settings)).toBe(true)
    expect(isMailboxReady({ ...w.settings, mailboxEnabled: false })).toBe(false)
  })

  it('склонение в toast', () => {
    const r = (n: number) => receivedText({ idle: false, saved: n, duplicates: 0, rejected: 0, unreadable: 0, discarded: 0, items: [] })
    expect([r(0), r(1), r(2), r(5), r(11), r(12), r(21), r(24), r(111)]).toEqual([
      '', 'С телефона: 1 запись', 'С телефона: 2 записи', 'С телефона: 5 записей', 'С телефона: 11 записей',
      'С телефона: 12 записей', 'С телефона: 21 запись', 'С телефона: 24 записи', 'С телефона: 111 записей',
    ])
  })

  it('список принятых помнит последние 300 и переживает перезапуск', () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    const a = createSeenStore(storage)
    for (let i = 0; i < 310; i++) a.add(`id${i}`)
    const b = createSeenStore(storage)
    expect(b.has('id309')).toBe(true)
    expect(b.has('id5')).toBe(false) // вытеснен
  })
})
