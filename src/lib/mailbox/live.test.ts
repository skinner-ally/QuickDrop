import { describe, expect, it } from 'vitest'
import type { Item } from '@/types'
import { mailboxDelete, mailboxFetchPending, mailboxPing, mailboxPutKey } from './client'
import { createSeenStore, drainMailbox, type MailboxDeps } from './inbox'
import { generateMailboxKeyPair, keyIdOf } from './seal'

/**
 * Живая проверка против настоящего Worker (workerd) по HTTP. По умолчанию пропускается.
 * Запуск: в папке worker — `npx wrangler dev --local --port 8787` с .dev.vars (CAPTURE_TOKEN и PULL_TOKEN из
 * 43 букв «c» и «p»), затем `QD_MAILBOX_LIVE=http://127.0.0.1:8787 npx vitest run src/lib/mailbox/live.test.ts`.
 */
const BASE = process.env.QD_MAILBOX_LIVE
const CAPTURE = 'c'.repeat(43)
const PULL = 'p'.repeat(43)

describe.skipIf(!BASE)('ящик на настоящем Worker', () => {
  it('телефон → ящик → ПК: запись доходит и ящик пустеет', async () => {
    const cfg = { url: BASE!, token: PULL }
    const pair = await generateMailboxKeyPair()
    await mailboxPutKey(cfg, pair.publicKey)
    const keyId = await keyIdOf(pair.publicKey)
    expect(await mailboxPing(cfg)).toEqual({ role: 'pull', hasKey: true, keyId })
    expect(await mailboxPing({ url: BASE!, token: CAPTURE })).toEqual({ role: 'capture', hasKey: true, keyId })

    // старое содержимое от прошлых запусков
    for (const e of await mailboxFetchPending(cfg)) await mailboxDelete(cfg, e.id)

    for (const body of [
      { v: 1, kind: 'link', url: 'https://example.com/live', title: 'Живая ссылка' },
      { v: 1, kind: 'selection', text: 'Заметка с телефона 📱' },
    ]) {
      const res = await fetch(`${BASE}/v1/drop`, {
        method: 'POST',
        headers: { authorization: `Bearer ${CAPTURE}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(200)
    }
    // телефон читать не может
    expect((await fetch(`${BASE}/v1/pending`, { headers: { authorization: `Bearer ${CAPTURE}` } })).status).toBe(403)
    expect((await fetch(`${BASE}/v1/ping`)).status).toBe(401)

    const created: unknown[] = []
    const deps: MailboxDeps = {
      getSettings: async () => ({ mailboxEnabled: true, mailboxUrl: BASE!, mailboxToken: PULL, mailboxKey: pair.privateKey }),
      ping: (c) => mailboxPing(c),
      fetchPending: (c, after) => mailboxFetchPending(c, after),
      deleteEntry: (c, id) => mailboxDelete(c, id),
      createAndEnrich: async (input) => {
        created.push(input)
        return input as unknown as Item
      },
      findDuplicateLink: async () => undefined,
      seen: createSeenStore(undefined),
    }
    const report = await drainMailbox(deps)
    expect(report.error).toBeUndefined()
    expect(report.saved).toBe(2)
    expect(created).toMatchObject([
      { type: 'link', url: 'https://example.com/live', title: 'Живая ссылка', source: 'share' },
      { type: 'text', content: 'Заметка с телефона 📱', source: 'share' },
    ])
    expect(await mailboxFetchPending(cfg)).toEqual([])
  })
})
