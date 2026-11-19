import { toast } from 'sonner'
import { describeError } from '@/lib/errors'
import { displayTitle } from '@/lib/itemTitle'
import { isCaptureWindow, isTauri } from '@/lib/platform'
import type { Item, NewItemInput, Settings } from '@/types'
import {
  isMailboxToken,
  mailboxDelete,
  mailboxFetchPending,
  mailboxPing,
  mailboxUrlError,
  MailboxError,
  type MailboxConfig,
  type PendingEntry,
  type PingResult,
} from './client'
import { phoneMessageToInput } from './phoneMessage'
import { keyIdOf, openEnvelope, publicKeyFromPrivate } from './seal'

/**
 * Приём записей с телефона из ящика: сверить ключ ящика со своим → забрать порцию → расшифровать ключом ПК →
 * создать запись во «Входящих» (createAndEnrich) → удалить её из ящика. Запись удаляется из ящика только после
 * сохранения: сбой посередине ничего не теряет, а повторную доставку гасит список принятых идентификаторов.
 * Только главное окно в Tauri; мини-окно и веб-сборка ящик не опрашивают.
 */

export type MailboxSettings = Pick<Settings, 'mailboxEnabled' | 'mailboxUrl' | 'mailboxToken' | 'mailboxKey'>

export interface MailboxReport {
  /** Приём выключен или не настроен: ящик не опрашивался. */
  idle: boolean
  saved: number
  /** Ссылка уже была в базе: запись не создавалась, из ящика убрана. */
  duplicates: number
  /** Содержимое не годится (не наш формат): из ящика убрано, потому что не станет лучше. */
  rejected: number
  /** Не открылись нашим ключом по неясной причине: остаются в ящике до истечения срока (30 суток). */
  unreadable: number
  /** Запечатаны прежним ключом ПК (отпечаток другой, а ящик уже на нашем ключе): прочитать нельзя, из ящика убраны. */
  discarded: number
  /** Сбой связи, базы или ключа: цикл остановлен, неотправленное осталось в ящике. */
  error?: string
  /** Созданные записи — для уведомления. */
  items: Item[]
}

/** Список уже принятых идентификаторов (защита от повторной доставки, если удаление из ящика не удалось). */
export interface SeenStore {
  has(id: string): boolean
  add(id: string): void
}

export interface MailboxDeps {
  getSettings(): Promise<MailboxSettings>
  ping(cfg: MailboxConfig): Promise<PingResult>
  fetchPending(cfg: MailboxConfig, after: string): Promise<PendingEntry[]>
  deleteEntry(cfg: MailboxConfig, id: string): Promise<void>
  createAndEnrich(input: NewItemInput): Promise<Item>
  findDuplicateLink(url: string): Promise<Item | undefined>
  seen: SeenStore
}

/** За один проход — не больше стольких порций (по 10): защита от бесконечного цикла. */
export const MAX_BATCHES = 20
const SEEN_KEY = 'qd-mailbox-seen'
const SEEN_MAX = 300

export const KEY_MISMATCH_ERROR =
  'Ключ ящика не совпадает с ключом этого компьютера. Нажмите «Подключить» в настройках «Телефон». Если вы ключ не меняли, смените токены: node setup.mjs --rotate'
export const KEY_BROKEN_ERROR = 'Ключ ПК повреждён. Нажмите «Подключить» в настройках «Телефон»'

/** Принятые идентификаторы в localStorage; нет хранилища — только в памяти. */
export function createSeenStore(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): SeenStore {
  let ids: string[] = []
  try {
    const raw = storage?.getItem(SEEN_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === 'string').slice(-SEEN_MAX)
  } catch {
    ids = []
  }
  const set = new Set(ids)
  return {
    has: (id) => set.has(id),
    add(id) {
      if (set.has(id)) return
      set.add(id)
      ids.push(id)
      if (ids.length > SEEN_MAX) set.delete(ids.shift()!)
      try {
        storage?.setItem(SEEN_KEY, JSON.stringify(ids))
      } catch {
        // Хранилище недоступно: список живёт, пока открыто окно.
      }
    },
  }
}

const emptyReport = (idle: boolean): MailboxReport => ({
  idle,
  saved: 0,
  duplicates: 0,
  rejected: 0,
  unreadable: 0,
  discarded: 0,
  items: [],
})

export function isMailboxReady(s: MailboxSettings): boolean {
  return s.mailboxEnabled && !mailboxUrlError(s.mailboxUrl) && isMailboxToken(s.mailboxToken) && s.mailboxKey !== ''
}

const sameSetup = (a: MailboxSettings, b: MailboxSettings) =>
  a.mailboxUrl === b.mailboxUrl && a.mailboxToken === b.mailboxToken && a.mailboxKey === b.mailboxKey

/**
 * Один проход по ящику. Не бросает: сбои — в report.error. Порции идут по курсору `after`, поэтому нечитаемая
 * запись не загораживает следующие. Настройки перечитываются на каждой порции: выключение приёма, смена адреса
 * или «Удалить все данные» посреди прохода останавливают его.
 */
export async function drainMailbox(deps: MailboxDeps): Promise<MailboxReport> {
  const settings = await deps.getSettings()
  if (!isMailboxReady(settings)) return emptyReport(true)
  const cfg: MailboxConfig = { url: settings.mailboxUrl, token: settings.mailboxToken }
  const report = emptyReport(false)

  let myKeyId: string
  try {
    myKeyId = await keyIdOf(publicKeyFromPrivate(settings.mailboxKey))
  } catch {
    report.error = KEY_BROKEN_ERROR
    return report
  }

  try {
    // Ящик должен запечатывать под наш ключ. Иначе (его подменили или ПК переустановили) ничего не удаляем:
    // записи под чужим ключом нам не прочитать, а решать, что с ящиком, должен человек.
    const ping = await deps.ping(cfg)
    if (ping.keyId !== myKeyId) {
      report.error = KEY_MISMATCH_ERROR
      return report
    }

    let after = ''
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      if (batch > 0) {
        const now = await deps.getSettings()
        if (!isMailboxReady(now) || !sameSetup(now, settings)) break
      }
      const entries = await deps.fetchPending(cfg, after)
      if (entries.length === 0) break
      for (const entry of entries) {
        after = entry.id
        if (entry.gone) continue
        const gone = async () => {
          try {
            await deps.deleteEntry(cfg, entry.id)
          } catch (e) {
            // Не удалилась — не страшно: запись помечена принятой и повторно не создастся.
            if (e instanceof MailboxError && e.kind === 'auth') throw e
          }
        }
        if (deps.seen.has(entry.id)) {
          await gone()
          continue
        }
        if (!entry.envelope) {
          report.unreadable++
          continue
        }
        if (entry.envelope.kid && entry.envelope.kid !== myKeyId) {
          // Ящик уже на нашем ключе (проверено выше), значит это остаток от прежнего ключа: ни сейчас, ни потом
          // не откроется, а место в очереди и квоту KV занимает. Убираем и сообщаем.
          report.discarded++
          await gone()
          continue
        }
        let plain: Uint8Array
        try {
          plain = await openEnvelope(settings.mailboxKey, entry.envelope)
        } catch {
          // Отпечаток наш, а не открылось: повреждение или сбой. Запись не трогаем.
          report.unreadable++
          continue
        }
        let input: NewItemInput
        try {
          input = phoneMessageToInput(JSON.parse(new TextDecoder().decode(plain)) as unknown)
        } catch {
          // Открылось, но это не наша запись: лучше не станет, из ящика убираем.
          report.rejected++
          await gone()
          continue
        }
        if (input.type === 'link' && input.url && (await deps.findDuplicateLink(input.url))) {
          report.duplicates++
          deps.seen.add(entry.id)
          await gone()
          continue
        }
        const item = await deps.createAndEnrich(input)
        deps.seen.add(entry.id)
        report.saved++
        report.items.push(item)
        await gone()
      }
    }
  } catch (e) {
    report.error = e instanceof MailboxError ? e.message : describeError(e, 'Не удалось получить записи с телефона')
  }
  return report
}

// ───────────────────────── окно приложения ─────────────────────────

async function realDeps(): Promise<MailboxDeps> {
  const [{ getSettings }, repo, actions] = await Promise.all([
    import('@/db/settings'),
    import('@/db/repo'),
    import('@/lib/actions'),
  ])
  return {
    getSettings,
    ping: (cfg) => mailboxPing(cfg),
    fetchPending: (cfg, after) => mailboxFetchPending(cfg, after),
    deleteEntry: (cfg, id) => mailboxDelete(cfg, id),
    createAndEnrich: actions.createAndEnrich,
    findDuplicateLink: (url) => repo.findDuplicateLink(url),
    seen: createSeenStore(typeof localStorage === 'undefined' ? undefined : localStorage),
  }
}

/** Текст для toast о принятом; пусто — показывать нечего. */
export function receivedText(report: MailboxReport): string {
  const n = report.saved
  if (n === 0) return ''
  const mod10 = n % 10
  const mod100 = n % 100
  let word = 'записей'
  if (mod10 === 1 && mod100 !== 11) word = 'запись'
  else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) word = 'записи'
  return `С телефона: ${n} ${word}`
}

// ───────────────────────── последний проход (для экрана настроек) ─────────────────────────

export interface MailboxLast {
  at: number
  report: MailboxReport
}

let last: MailboxLast | null = null
const listeners = new Set<() => void>()

/** Итог последнего прохода (таймер или кнопка); null — проходов ещё не было. Ссылка меняется только с новым итогом. */
export const getLastMailbox = (): MailboxLast | null => last
export function subscribeMailbox(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
function remember(report: MailboxReport): void {
  last = { at: Date.now(), report }
  for (const cb of listeners) cb()
}

// ───────────────────────── уведомления ─────────────────────────

// Одно и то же состояние не повторяется тостом каждые пять минут: показывается при смене.
let shownError = ''
let shownUnreadable = 0

function notify(report: MailboxReport): void {
  const visible = typeof document !== 'undefined' && document.visibilityState === 'visible'
  if (!report.error) shownError = ''
  if (report.unreadable === 0) shownUnreadable = 0
  if (!visible) return

  const text = receivedText(report)
  if (text) {
    const first = report.items[0]
    toast.success(text, {
      description: first && report.items.length === 1 ? displayTitle(first) : undefined,
      action: first
        ? {
            label: 'Открыть',
            onClick: () => {
              void import('@/lib/actions')
                .then((m) => m.openItemInSection(first))
                .catch((err) => console.warn('[mailbox] не удалось открыть запись', err))
            },
          }
        : undefined,
    })
  }
  if (report.discarded > 0) {
    toast.warning(`Убрано из ящика записей под прежним ключом: ${report.discarded}`, {
      description: 'Их запечатали до смены ключа ПК, прочитать их уже нельзя',
    })
  }
  if (report.unreadable > 0 && report.unreadable !== shownUnreadable) {
    shownUnreadable = report.unreadable
    toast.warning(`Не открылись в ящике: ${report.unreadable}`, {
      description: 'Они останутся в ящике до истечения срока (30 суток)',
    })
  }
  if (report.error && report.error !== shownError) {
    shownError = report.error
    toast.error(`Приём с телефона не работает: ${report.error}`)
  }
}

let draining: Promise<MailboxReport> | null = null

/**
 * Опросить ящик сейчас. Два вызова одновременно делят один проход.
 * announce=false — вызывающий сам покажет итог (кнопка в настройках), toast не показывается.
 */
export function drainMailboxNow(announce = true): Promise<MailboxReport> {
  if (!isTauri() || isCaptureWindow()) return Promise.resolve(emptyReport(true))
  if (draining) return draining
  draining = (async () => {
    try {
      const report = await drainMailbox(await realDeps())
      remember(report)
      if (announce) notify(report)
      return report
    } finally {
      draining = null
    }
  })()
  return draining
}

export const MAILBOX_POLL_MS = 5 * 60_000
/**
 * Возврат к окну не опрашивает чаще, чем раз в это время. Бесплатный KV Cloudflare — 1000 запросов «список» в
 * сутки: таймер даёт 288, остальное остаётся на возвраты к окну (≈ 300 за десять часов работы).
 */
export const MAILBOX_FOCUS_GAP_MS = 2 * 60_000
let started = false

/** Запуск опроса: первый проход через 8 с, дальше раз в 5 минут и при возвращении к окну. Идемпотентна. */
export function startMailbox(): void {
  if (started || !isTauri() || isCaptureWindow()) return
  started = true
  let lastRun = 0
  const run = () => {
    lastRun = Date.now()
    void drainMailboxNow().catch((err) => console.warn('[mailbox] проход не удался', err))
  }
  window.setTimeout(run, 8_000)
  window.setInterval(run, MAILBOX_POLL_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRun > MAILBOX_FOCUS_GAP_MS) run()
  })
}
