import { describe, expect, it } from 'vitest'
import { MailboxError, mailboxPing, type FetchLike } from './client'
import { connectMailbox, dropUrl, mailboxStatusText, renewMailboxKey, reportToast } from './setup'
import { generateMailboxKeyPair, keyIdOf, publicKeyFromPrivate } from './seal'
import { CAPTURE, PULL, URL_BASE, fetchTo, makeEnv, memoryKv } from '../../test/mailboxKit'

const report = (over = {}) => ({ idle: false, saved: 0, duplicates: 0, rejected: 0, unreadable: 0, discarded: 0, items: [], ...over })
const caught = (p: Promise<unknown>) => p.catch((e: unknown) => e) as Promise<MailboxError>

describe('подключение ящика', () => {
  it('создаёт ключ и передаёт ящику открытый', async () => {
    const kv = memoryKv()
    const f = fetchTo(makeEnv(kv))
    const res = await connectMailbox({ url: `${URL_BASE}/`, token: PULL, key: '' }, { fetchImpl: f })
    expect(res).toMatchObject({ url: URL_BASE, keyCreated: true })
    expect(kv.map.get('cfg:pubkey')).toBe(publicKeyFromPrivate(res.key))
    expect(await mailboxPing({ url: URL_BASE, token: PULL }, f)).toMatchObject({ hasKey: true, keyId: await keyIdOf(publicKeyFromPrivate(res.key)) })
  })

  it('повторное подключение сохраняет прежний ключ и ничего не перезаписывает', async () => {
    const f = fetchTo(makeEnv())
    const first = await connectMailbox({ url: URL_BASE, token: PULL, key: '' }, { fetchImpl: f })
    const saved: string[] = []
    const again = await connectMailbox(
      { url: URL_BASE, token: PULL, key: first.key },
      { fetchImpl: f, persistKey: async (k) => void saved.push(k) },
    )
    expect(again).toMatchObject({ key: first.key, keyCreated: false })
    expect(saved).toEqual([])
  })

  it('повреждённый сохранённый ключ заменяется новым', async () => {
    const res = await connectMailbox({ url: URL_BASE, token: PULL, key: '{"kty":"oops"}' }, { fetchImpl: fetchTo(makeEnv()) })
    expect(res.keyCreated).toBe(true)
  })

  it('токен телефона вместо токена ПК — подсказка, а не «неверный токен»', async () => {
    const err = await caught(connectMailbox({ url: URL_BASE, token: CAPTURE, key: '' }, { fetchImpl: fetchTo(makeEnv()) }))
    expect(err).toBeInstanceOf(MailboxError)
    expect(err.message).toContain('токен телефона')
  })

  it('чужой токен и плохой адрес отвергаются', async () => {
    const o = { fetchImpl: fetchTo(makeEnv()) }
    expect((await caught(connectMailbox({ url: URL_BASE, token: 'z'.repeat(43), key: '' }, o))).kind).toBe('auth')
    expect((await caught(connectMailbox({ url: 'http://a.example', token: PULL, key: '' }, o))).kind).toBe('config')
    expect((await caught(connectMailbox({ url: URL_BASE, token: 'коротко', key: '' }, o))).kind).toBe('config')
  })

  it('ключ сохраняется на ПК раньше, чем ящик узнаёт открытый', async () => {
    const order: string[] = []
    const inner = fetchTo(makeEnv())
    const f: FetchLike = (input, init) => {
      if (init?.method === 'PUT') order.push('put')
      return inner(input, init)
    }
    await connectMailbox({ url: URL_BASE, token: PULL, key: '' }, { fetchImpl: f, persistKey: async () => void order.push('save') })
    expect(order).toEqual(['save', 'put'])
  })

  it('ящик отказал — прежний ключ возвращается на место', async () => {
    const old = await generateMailboxKeyPair()
    const stored = { key: old.privateKey }
    const inner = fetchTo(makeEnv())
    const f: FetchLike = (input, init) =>
      init?.method === 'PUT' ? Promise.reject(new TypeError('нет сети')) : inner(input, init)
    const err = await caught(
      renewMailboxKey({ url: URL_BASE, token: PULL }, old.privateKey, {
        fetchImpl: f,
        persistKey: async (k) => void (stored.key = k),
      }),
    )
    expect(err.kind).toBe('network')
    expect(stored.key).toBe(old.privateKey)
  })

  it('сбой сохранения ключа — ящик не получает новый открытый ключ', async () => {
    const kv = memoryKv()
    const err = await caught(
      connectMailbox(
        { url: URL_BASE, token: PULL, key: '' },
        { fetchImpl: fetchTo(makeEnv(kv)), persistKey: async () => Promise.reject(new Error('хранилище переполнено')) },
      ),
    )
    expect(err.message).toContain('переполнено')
    expect(kv.map.has('cfg:pubkey')).toBe(false)
  })

  it('новый ключ заменяет прежний в ящике', async () => {
    const kv = memoryKv()
    const f = fetchTo(makeEnv(kv))
    const old = await generateMailboxKeyPair()
    await connectMailbox({ url: URL_BASE, token: PULL, key: old.privateKey }, { fetchImpl: f })
    const fresh = await renewMailboxKey({ url: URL_BASE, token: PULL }, old.privateKey, { fetchImpl: f })
    expect(fresh).not.toBe(old.privateKey)
    expect(kv.map.get('cfg:pubkey')).toBe(publicKeyFromPrivate(fresh))
  })
})

describe('тексты экрана', () => {
  it('адрес для телефона', () => {
    expect(dropUrl('https://a.workers.dev/')).toBe('https://a.workers.dev/v1/drop')
    expect(dropUrl('мусор')).toBe('')
  })

  it('состояние, включая ошибку последней (фоновой) проверки', async () => {
    const pair = await generateMailboxKeyPair()
    const ok = { mailboxEnabled: true, mailboxUrl: URL_BASE, mailboxToken: PULL, mailboxKey: pair.privateKey }
    expect(mailboxStatusText({ ...ok, mailboxEnabled: false })).toEqual({ text: 'Выключено', error: false })
    expect(mailboxStatusText(ok).error).toBe(false)
    expect(mailboxStatusText({ ...ok, mailboxKey: '' }).error).toBe(true)
    const broken = mailboxStatusText(ok, 'Ящик не принял токен')
    expect(broken.error).toBe(true)
    expect(broken.text).toContain('Ящик не принял токен')
  })

  it('итог проверки', () => {
    expect(reportToast(report({ idle: true }))[0]).toBe('error')
    expect(reportToast(report({ error: 'нет сети' }))).toEqual(['error', 'нет сети'])
    expect(reportToast(report())).toEqual(['info', 'В ящике пусто: новых записей нет'])
    expect(reportToast(report({ saved: 2, duplicates: 1 }))).toEqual(['success', 'С телефона: 2 записи; уже были в базе: 1'])
    expect(reportToast(report({ unreadable: 3 }))).toEqual(['info', 'не открылись: 3'])
    expect(reportToast(report({ discarded: 4 }))).toEqual(['info', 'убрано записей под прежним ключом: 4'])
  })
})
