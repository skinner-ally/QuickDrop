#!/usr/bin/env node
// Установка «ящика QuickDrop» на Cloudflare одной командой:  node setup.mjs
//
// Что делает: проверяет вход в Cloudflare (при необходимости открывает браузер), создаёт хранилище KV,
// выкладывает Worker, создаёт два случайных токена и записывает их в Cloudflare как секреты.
// Токены печатаются в терминале и сохраняются в worker/tokens.local.txt (в git не попадает).
//
// Повторный запуск безопасен: код Worker обновляется, токены остаются прежними.
// Выдать новые токены (старые перестанут работать):  node setup.mjs --rotate

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
process.chdir(here)

const CONFIG = 'wrangler.local.toml'
const TOKENS_FILE = 'tokens.local.txt'
const KV_TITLE = 'quickdrop-mailbox'
const rotate = process.argv.includes('--rotate')
const isWindows = process.platform === 'win32'

const say = (s = '') => console.log(s)
const die = (s) => {
  console.error(`\nОШИБКА: ${s}\n`)
  process.exit(1)
}

/** Запуск wrangler. input — то, что подаётся на stdin (так передаются секреты: не через командную строку). */
function wrangler(args, { input, inherit = false } = {}) {
  const res = spawnSync('npx', ['--yes', 'wrangler@4', ...args], {
    encoding: 'utf8',
    shell: isWindows, // на Windows npx — это npx.cmd
    input,
    stdio: inherit ? ['inherit', 'inherit', 'inherit'] : input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
  })
  return { ok: res.status === 0, out: `${res.stdout ?? ''}${res.stderr ?? ''}`, stdout: res.stdout ?? '' }
}

/** Пояснение к частой причине сбоя: в аккаунте несколько учётных записей Cloudflare. */
const explain = (out) =>
  /more than one account/i.test(out)
    ? `${out.trim()}\n\nУ вас несколько аккаунтов Cloudflare. Укажите нужный и запустите скрипт ещё раз (идентификатор — в адресе панели dash.cloudflare.com):\n  $env:CLOUDFLARE_ACCOUNT_ID = "ваш-идентификатор"; node setup.mjs`
    : out.trim()

function makeToken() {
  return randomBytes(32).toString('base64url') // 43 символа
}

say('QuickDrop: установка ящика на Cloudflare\n')

// 1. Вход в Cloudflare
say('1/5. Проверяю вход в Cloudflare…')
let who = wrangler(['whoami'])
if (!who.ok || /not authenticated/i.test(who.out)) {
  say('     Вы ещё не вошли. Сейчас откроется браузер: войдите в Cloudflare и нажмите «Allow».')
  if (!wrangler(['login'], { inherit: true }).ok) die('Не удалось войти в Cloudflare.')
  who = wrangler(['whoami'])
  if (!who.ok || /not authenticated/i.test(who.out)) die('Вход в Cloudflare не выполнен.')
}
say('     Вход выполнен.')

// 2. Хранилище KV
say('2/5. Готовлю хранилище для записей…')
const findKv = () => {
  const r = wrangler(['kv', 'namespace', 'list'])
  // Разбирается только stdout: предупреждения wrangler в stderr не должны ломать JSON.
  const start = r.stdout.indexOf('[')
  const end = r.stdout.lastIndexOf(']')
  if (!r.ok || start < 0 || end < start) return { error: explain(r.out) }
  try {
    const list = JSON.parse(r.stdout.slice(start, end + 1))
    return { id: list.find((n) => n.title === KV_TITLE)?.id }
  } catch {
    return { error: explain(r.out) }
  }
}
let kv = findKv()
if (kv.error !== undefined) die(`Не удалось получить список хранилищ:\n${kv.error}`)
if (!kv.id) {
  // wrangler называет хранилище ровно по аргументу, поэтому создаём с тем самым именем, которое ищем.
  const created = wrangler(['kv', 'namespace', 'create', KV_TITLE])
  if (!created.ok) die(`Не удалось создать хранилище:\n${explain(created.out)}`)
  kv = findKv()
  if (!kv.id) die('Хранилище создано, но не найдено в списке. Запустите скрипт ещё раз.')
}
writeFileSync(CONFIG, readFileSync('wrangler.toml', 'utf8').replace('__KV_ID__', kv.id))
say('     Готово.')

// 3. Worker
say('3/5. Выкладываю Worker (если Cloudflare спросит про имя поддомена workers.dev — придумайте любое)…')
if (!wrangler(['deploy', '--config', CONFIG], { inherit: true }).ok) die('Не удалось выложить Worker.')

// 4. Токены
say('\n4/5. Токены доступа…')
let tokens
const fromFile = () => {
  if (!existsSync(TOKENS_FILE)) return undefined
  const text = readFileSync(TOKENS_FILE, 'utf8')
  const pull = /Токен ПК[^\n]*:\s*(\S+)/.exec(text)?.[1]
  const capture = /Токен телефона[^\n]*:\s*(\S+)/.exec(text)?.[1]
  const url = /Адрес ящика:\s*(\S+)/.exec(text)?.[1]
  return pull && capture && url ? { pull, capture, url } : undefined
}
tokens = rotate ? undefined : fromFile()
if (tokens) {
  say('     Токены уже выданы раньше и остались прежними (сменить: node setup.mjs --rotate).')
} else {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  let url = ''
  const WORKER_URL = /^https:\/\/quickdrop-mailbox\.[a-z0-9-]+\.workers\.dev$/i
  while (!WORKER_URL.test(url)) {
    say('     Найдите в тексте выше строку с адресом вида https://quickdrop-mailbox.ВАШЕ-ИМЯ.workers.dev')
    url = (await rl.question('     Вставьте этот адрес сюда и нажмите Enter: ')).trim().replace(/\/+$/, '')
    // Частая ошибка: вставлен адрес аккаунта https://ИМЯ.workers.dev без имени ящика — дописываем его сами.
    const bare = /^https:\/\/([a-z0-9-]+\.workers\.dev)$/i.exec(url)
    if (bare && !bare[1].startsWith('quickdrop-mailbox.')) url = `https://quickdrop-mailbox.${bare[1]}`
    if (!WORKER_URL.test(url)) say('     Это не похоже на адрес ящика: он должен начинаться с https://quickdrop-mailbox.')
  }
  rl.close()
  const next = { pull: makeToken(), capture: makeToken(), url }
  // Пока секреты записываются, прежний файл с токенами недостоверен: если запись оборвётся посередине,
  // часть токенов в Cloudflare уже новая. Файл убираем сразу, чтобы повторный запуск выдал токены заново.
  if (existsSync(TOKENS_FILE)) unlinkSync(TOKENS_FILE)
  for (const [name, value] of [['PULL_TOKEN', next.pull], ['CAPTURE_TOKEN', next.capture]]) {
    const r = wrangler(['secret', 'put', name, '--config', CONFIG], { input: `${value}\n` })
    if (!r.ok) {
      die(`Не удалось сохранить ${name}:\n${explain(r.out)}\n\nТокены не выданы. Запустите скрипт ещё раз: node setup.mjs`)
    }
  }
  writeFileSync(
    TOKENS_FILE,
    [
      'Это секреты вашего ящика. Не публикуйте файл и не отправляйте его никому.',
      `Адрес ящика: ${next.url}`,
      `Токен ПК (вставить в QuickDrop на компьютере): ${next.pull}`,
      `Токен телефона (вставить в команду на iPhone): ${next.capture}`,
      '',
    ].join('\n'),
  )
  tokens = next
  say('     Токены созданы и записаны в Cloudflare.')
}

// 5. Итог
say('\n5/5. Готово!\n')
say(`Адрес ящика:        ${tokens.url}`)
say(`Токен ПК:           ${tokens.pull}`)
say(`Токен телефона:     ${tokens.capture}`)
say(`\nВсё это сохранено в файле ${join(here, TOKENS_FILE)}`)
say('Дальше: QuickDrop → Настройки → «Телефон» — вставьте адрес и токен ПК.')
