import {
  MailboxError,
  isMailboxToken,
  mailboxPing,
  mailboxPutKey,
  mailboxUrlError,
  normalizeMailboxUrl,
  type FetchLike,
} from './client'
import { isMailboxReady, receivedText, type MailboxReport, type MailboxSettings } from './inbox'
import { generateMailboxKeyPair, publicKeyFromPrivate } from './seal'

/** Подключение ящика и тексты для экрана настроек: чистая логика без React и базы. */

export interface ConnectInput {
  url: string
  token: string
  /** Уже имеющийся закрытый ключ ПК; пусто — создать новый. */
  key: string
}

export interface ConnectResult {
  url: string
  /** Закрытый ключ, который нужно сохранить в настройках (прежний или новый). */
  key: string
  /** Создан ли ключ только что. */
  keyCreated: boolean
}

export interface KeyOptions {
  fetchImpl?: FetchLike
  /**
   * Сохранить закрытый ключ на ПК. Вызывается ДО передачи открытого ящику: иначе сбой сохранения оставил бы
   * ящик запечатывающим под ключ, которого у нас нет. Если передача не удалась, ключ возвращается прежним.
   */
  persistKey?: (key: string) => Promise<void>
}

/**
 * Подключение: проверить адрес и токен → убедиться, что это токен ПК, а не телефона → сохранить ключ →
 * передать ящику открытый ключ. Бросает MailboxError с готовым текстом.
 */
export async function connectMailbox(input: ConnectInput, options: KeyOptions = {}): Promise<ConnectResult> {
  const { fetchImpl } = options
  const urlError = mailboxUrlError(input.url)
  if (urlError) throw new MailboxError('config', urlError)
  if (!isMailboxToken(input.token)) throw new MailboxError('config', 'Токен ПК не указан или записан неверно')
  const cfg = { url: normalizeMailboxUrl(input.url), token: input.token.trim() }

  const ping = await mailboxPing(cfg, fetchImpl)
  if (ping.role !== 'pull') {
    throw new MailboxError('auth', 'Это токен телефона. В QuickDrop нужен токен ПК — второй из файла tokens.local.txt')
  }

  let key = input.key
  let keyCreated = false
  if (key) {
    try {
      publicKeyFromPrivate(key)
    } catch {
      key = ''
    }
  }
  if (!key) {
    key = (await generateMailboxKeyPair()).privateKey
    keyCreated = true
  }
  await putWithKey(cfg, key, input.key, options)
  return { url: cfg.url, key, keyCreated }
}

/** Сохранить ключ, передать ящику; при отказе ящика вернуть прежний ключ на место. */
async function putWithKey(
  cfg: { url: string; token: string },
  key: string,
  previousKey: string,
  { fetchImpl, persistKey }: KeyOptions,
): Promise<void> {
  const changed = key !== previousKey
  if (changed) await persistKey?.(key)
  try {
    await mailboxPutKey(cfg, publicKeyFromPrivate(key), fetchImpl)
  } catch (e) {
    if (changed) await persistKey?.(previousKey).catch(() => undefined)
    throw e
  }
}

/**
 * Новая пара ключей: ящик запечатывает дальше новым ключом. Записи, лежащие в ящике под прежним, станут нечитаемыми
 * (приём уберёт их из ящика с уведомлением). Возвращает закрытый ключ.
 */
export async function renewMailboxKey(
  cfg: { url: string; token: string },
  previousKey: string,
  options: KeyOptions = {},
): Promise<string> {
  const pair = await generateMailboxKeyPair()
  await putWithKey({ url: normalizeMailboxUrl(cfg.url), token: cfg.token }, pair.privateKey, previousKey, options)
  return pair.privateKey
}

/** Адрес, который вписывается в команду на телефоне. */
export function dropUrl(mailboxUrl: string): string {
  return mailboxUrlError(mailboxUrl) ? '' : `${normalizeMailboxUrl(mailboxUrl)}/v1/drop`
}

/**
 * Строка состояния под переключателем. lastError — ошибка последнего прохода (в том числе фонового): без неё
 * «Включено» могло бы неделями висеть над не работающим приёмом.
 */
export function mailboxStatusText(s: MailboxSettings, lastError?: string): { text: string; error: boolean } {
  if (!s.mailboxEnabled) return { text: 'Выключено', error: false }
  if (!isMailboxReady(s)) return { text: 'Не хватает адреса, токена или ключа: нажмите «Подключить»', error: true }
  if (lastError) return { text: `Включено, но последняя проверка не удалась: ${lastError}`, error: true }
  return { text: 'Включено: ящик проверяется раз в 5 минут и при возвращении к окну', error: false }
}

/** Итог ручной проверки для toast: [вид, текст]. */
export function reportToast(report: MailboxReport): ['success' | 'info' | 'error', string] {
  if (report.idle) return ['error', 'Приём не настроен: укажите адрес и токен и нажмите «Подключить»']
  if (report.error) return ['error', report.error]
  const parts: string[] = []
  const got = receivedText(report)
  if (got) parts.push(got)
  if (report.duplicates > 0) parts.push(`уже были в базе: ${report.duplicates}`)
  if (report.rejected > 0) parts.push(`не прошли проверку: ${report.rejected}`)
  if (report.discarded > 0) parts.push(`убрано записей под прежним ключом: ${report.discarded}`)
  if (report.unreadable > 0) parts.push(`не открылись: ${report.unreadable}`)
  if (parts.length === 0) return ['info', 'В ящике пусто: новых записей нет']
  return [report.saved > 0 ? 'success' : 'info', parts.join('; ')]
}
