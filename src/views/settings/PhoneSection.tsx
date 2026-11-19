import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { setSetting, setSettings } from '@/db/settings'
import { copyText } from '@/lib/actions'
import { describeError } from '@/lib/errors'
import { isMailboxToken, mailboxUrlError, normalizeMailboxUrl } from '@/lib/mailbox/client'
import { drainMailboxNow, getLastMailbox, subscribeMailbox } from '@/lib/mailbox/inbox'
import { connectMailbox, dropUrl, mailboxStatusText, renewMailboxKey, reportToast } from '@/lib/mailbox/setup'
import { isTauri } from '@/lib/platform'
import { confirmDialog } from '@/store/confirm'
import type { Settings } from '@/types'
import { CommitInput, Field, Row, Section, SwitchRow } from './Section'

const fail = (e: unknown) => toast.error(describeError(e))

function PhoneBlock({ settings }: { settings: Settings }) {
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const state = {
    mailboxEnabled: settings.mailboxEnabled,
    mailboxUrl: settings.mailboxUrl,
    mailboxToken: settings.mailboxToken,
    mailboxKey: settings.mailboxKey,
  }
  // Итог последней проверки, в том числе фоновой: иначе «Включено» висело бы над сломанным приёмом.
  const last = useSyncExternalStore(subscribeMailbox, getLastMailbox)
  const status = mailboxStatusText(state, last?.report.error)
  const canConnect = !mailboxUrlError(settings.mailboxUrl) && isMailboxToken(settings.mailboxToken)
  const phoneUrl = dropUrl(settings.mailboxUrl)

  const run = async (job: () => Promise<void>) => {
    setBusy(true)
    try {
      await job()
    } catch (e) {
      fail(e)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const connect = () =>
    run(async () => {
      const res = await connectMailbox(
        { url: settings.mailboxUrl, token: settings.mailboxToken, key: settings.mailboxKey },
        // Ключ записывается на ПК раньше, чем ящик узнает его открытую половину: см. setup.ts.
        { persistKey: (key) => setSetting('mailboxKey', key) },
      )
      await setSettings({ mailboxUrl: res.url, mailboxEnabled: true })
      toast.success(res.keyCreated ? 'Ящик подключён, ключ ПК создан' : 'Ящик подключён')
      const [kind, text] = reportToast(await drainMailboxNow(false))
      if (kind !== 'info') toast[kind](text)
    })

  const check = () =>
    run(async () => {
      const [kind, text] = reportToast(await drainMailboxNow(false))
      toast[kind](text)
    })

  const toggle = async (on: boolean) => {
    if (on) {
      // Включение — то же подключение: адрес и токен проверяются, ключ передаётся ящику. Просто поднять флаг нельзя:
      // токен ПК ушёл бы на адрес, которого ещё никто не проверял.
      if (!canConnect) {
        toast.error('Сначала укажите адрес и токен ПК')
        return
      }
      await connect()
      return
    }
    try {
      await setSetting('mailboxEnabled', false)
    } catch (e) {
      fail(e)
    }
  }

  const renewKey = async () => {
    const ok = await confirmDialog({
      title: 'Создать новый ключ ПК?',
      description:
        'Записи, которые лежат в ящике и ещё не получены, были запечатаны прежним ключом и станут нечитаемыми. Новые записи с телефона придут как обычно. Сначала нажмите «Проверить сейчас»: так вы заберёте всё, что уже ждёт.',
      confirmLabel: 'Создать новый',
    })
    if (!ok) return
    await run(async () => {
      await renewMailboxKey({ url: settings.mailboxUrl, token: settings.mailboxToken }, settings.mailboxKey, {
        persistKey: (key) => setSetting('mailboxKey', key),
      })
      toast.success('Новый ключ ПК создан и передан ящику')
    })
  }

  return (
    <>
      <Field
        label="Адрес ящика"
        htmlFor="mailbox-url"
        hint="Адрес вашего ящика на Cloudflare. Его печатает установочный скрипт worker/setup.mjs, см. docs/ТЕЛЕФОН.md"
      >
        <CommitInput
          id="mailbox-url"
          value={settings.mailboxUrl}
          placeholder="https://quickdrop-mailbox.ваше-имя.workers.dev"
          validate={(v) => (v.trim() === '' ? null : mailboxUrlError(v))}
          inlineCommitError
          onCommit={async (v) => {
            // Приём выключается: токен ПК уходит только на адрес, подтверждённый кнопкой «Подключить».
            await setSettings({ mailboxUrl: v.trim() === '' ? '' : normalizeMailboxUrl(v), mailboxEnabled: false })
          }}
        />
      </Field>

      <Field
        label="Токен ПК"
        htmlFor="mailbox-token"
        hint="Второй токен из файла worker/tokens.local.txt, не тот, что вписан в команду на iPhone. Хранится только на этом компьютере и не попадает в резервную копию"
      >
        <CommitInput
          id="mailbox-token"
          type="password"
          value={settings.mailboxToken}
          validate={(v) => (v.trim() === '' || isMailboxToken(v.trim()) ? null : 'Токен записан неверно: ожидается 43 символа без пробелов')}
          inlineCommitError
          onCommit={async (v) => {
            await setSettings({ mailboxToken: v.trim(), mailboxEnabled: false })
          }}
        />
      </Field>

      <Row className="flex-wrap">
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || !canConnect} onClick={() => void connect()}>
            <Icon name="link" />
            Подключить
          </Button>
          <Button variant="outline" disabled={busy || !settings.mailboxEnabled} onClick={() => void check()}>
            <Icon name="refresh" />
            Проверить сейчас
          </Button>
        </div>
      </Row>

      <SwitchRow
        id="mailbox-enabled"
        label="Принимать записи с телефона"
        hint="QuickDrop сам заглядывает в ящик и кладёт новые записи во «Входящие». Работает, пока приложение запущено (в трее тоже)"
        checked={settings.mailboxEnabled}
        disabled={busy}
        onChange={(v) => void toggle(v)}
      />

      <Row>
        <span className="text-2sm">Состояние</span>
        <p role="status" className={status.error ? 'text-2sm text-destructive' : 'text-2sm text-muted-foreground'}>
          {status.text}
        </p>
      </Row>

      {phoneUrl && (
        <Row className="flex-wrap">
          <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
            <span className="text-2sm font-medium pixel:font-semibold">Адрес для команды на iPhone</span>
            <span className="select-all break-all font-mono text-xs">{phoneUrl}</span>
            <span className="text-xs text-muted-foreground">
              Вместе с токеном телефона (первый токен из файла tokens.local.txt). Пошаговая инструкция: docs/ТЕЛЕФОН.md
            </span>
          </div>
          <Button variant="outline" onClick={() => void copyText(phoneUrl, 'Адрес скопирован')}>
            <Icon name="copy" />
            Копировать
          </Button>
        </Row>
      )}

      <div className="flex flex-col gap-1.5 px-divider pixel:pt-2">
        <h4 className="text-2sm font-medium pixel:font-semibold">Что с приватностью</h4>
        <p className="text-xs text-muted-foreground">
          Запись с телефона идёт по HTTPS в ваш ящик на Cloudflare. Ящик в тот же момент запечатывает её открытым ключом
          этого компьютера и хранит только шифротекст; прочитать его можно лишь здесь, закрытым ключом, который никуда не
          уходит и не попадает в копию. Пока запись обрабатывается, Cloudflare технически видит её в памяти. Полученное
          удаляется из ящика, а непринятое исчезает само через 30 дней. Токен телефона умеет только класть записи и
          ничего не читает.
        </p>
        <div>
          <Button
            variant="outline"
            disabled={busy || !settings.mailboxKey || !canConnect}
            onClick={() => void renewKey()}
          >
            <Icon name="refresh" />
            Новый ключ ПК
          </Button>
        </div>
      </div>
    </>
  )
}

export function PhoneSection({ settings }: { settings: Settings }) {
  return (
    <Section
      id="phone"
      title="Телефон"
      description="Записи с iPhone попадают во «Входящие» на этом компьютере через ваш личный ящик на Cloudflare"
    >
      {isTauri() ? (
        <PhoneBlock settings={settings} />
      ) : (
        <p className="text-xs text-muted-foreground">
          Приём записей с телефона настраивается в настольной версии QuickDrop: именно она забирает записи из ящика.
        </p>
      )}
    </Section>
  )
}
