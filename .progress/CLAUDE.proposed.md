# Предложения по правке CLAUDE.md (редизайн графа, 0.2.2, 2026-11-14)

Пользователь утвердил макет графа («Мокап утверждаю») и попросил перенести его в приложение и выпустить.
CLAUDE.md меняется только с его личного подтверждения; ниже — что в нём устарело после переноса.

## «Структура»
- `lib/` — добавить `pixelfx-kit/` (ядро pixelfx на JS, MIT, `LICENSE` и `NOTICE.md`; используется только сценой казни
  ноды: `core/index.js`, `fx/moves/node-smite.js`; типы — рядом, `*.d.ts`; линт его не проверяет — `.oxlintrc.json`).
- `lib/legacyGrid.ts` — перенос положений со старой сетки графа (32) на нынешнюю (48).
- `lib/devStress.ts` — только в dev: `window.__qdStress.seed(n)` / `.remove()` (1000 нод разных категорий с тегом «стресс»).
- `components/graph/` — `GraphSmite` (сцена казни поверх графа), `swarmDriver` (покадровый ход стаи).

## «Модель данных»
- «Схема Dexie — версия 2» → «версия 3»: v3 схему не меняет, upgrade переносит `positions` на сетку 48 (×1,5).
- `BACKUP_VERSION = 2 (читаются версии 1–2)` → `3 (читаются 1–3)`; у копий 1–2 положения при импорте
  переносятся на сетку 48 (`upgradeLegacyRawPosition`).

## «Контракты модулей»
- `lib/graphLayout.ts`: `GRAPH_NODE_SIZE = 24`, `GRAPH_CELL = 48` (были 16 и 32).
- `lib/actions.ts`: `actMoveGroup(moves, prev)` — перенос группы нод одним пакетом, toast «Перемещено N записей» с «Отменить».
- `lib/graph/swarm.ts` — стая при перетаскивании (пружины, задержка по расстоянию, `planSwarmDrop`, текст тоста);
  `lib/graph/smite.ts` — сцена казни при удалении ноды (стор `useSmite`, `smiteStruck`, `smiteFinished`);
  `lib/graph/draw.ts` — `drawSwarmTrails`; тема графа — `linkThin` (тонкая связь: контрастнее из `--graph-link`/`--graph-link-edge`).

## «Горячие клавиши» (граф)
- Перетаскивание ноды тянет за ней всю её категорию («медуза»); `Alt` — только одну ноду; запись без категории — одна;
  `Esc` во время переноса возвращает стаю.
- `Del` и пункт «Удалить» меню ноды — сцена казни (латник рубит ноду; в 35 % случаев нода уклоняется от первого удара);
  запись уходит в корзину в момент удара. При `prefers-reduced-motion` и больше трёх нод за раз — без сцены.

# Статус идеи (2026-11-15, после 0.2.2, не выпущено)

**Принято и внесено в CLAUDE.md 2026-11-17** (подтверждение пользователя: «да, внеси статус идеи в CLAUDE.md»).

Пользователь выбрал вариант «статус идеи»: у типа «Идея» появилось реальное отличие от «Текста».

## «Модель данных»
- `Item.ideaStatus?: IdeaStatus` (`'new' | 'active' | 'done' | 'later'` — «Новая», «В работе», «Сделана», «Отложена»;
  `IDEA_STATUSES`, `IDEA_STATUS_LABEL`, `ideaStatusOf(item)` в `types.ts`). Нет поля у идеи = «новая»; «новая» не пишется
  (`updateItem` сбрасывает поле при `undefined`, оно в `CLEARABLE_FIELDS`). Хранится и после смены типа. Схема Dexie
  не меняется (поле не индексируется), `BACKUP_VERSION` остаётся 3, `sanitizeItem` читает поле и отбрасывает «new» и мусор.
- `ItemFilter.ideaStatuses?: IdeaStatus[]` — любой из статусов; записи других типов не проходят; пустой массив — без ограничения
  (`lib/filter.ts`).

## «Контракты модулей» / поиск
- Оператор `idea:` (псевдоним `идея:`): `new|active|done|later`, русские `новая|в работе|сделана|отложена` и др. (`IDEA_ALIASES`
  в `search/query.ts`; значение с пробелом — в кавычках). `serializeFilter` пишет `idea:active,later` после типов.

## UI
- `ItemDetail`: выпадающий список статуса рядом со сменой типа, только у идей. `ItemCard`: бейдж статуса, кроме «Новая».
- `FilterBar`: ряд статусов виден, пока в фильтре выбран тип «Идеи»; снятие типа сбрасывает статусы (`typesPatch`).

# Приём записей с телефона через облачный ящик (2026-11-19, после 0.2.3, не выпущено, ЖДЁТ подтверждения)

Пользователь не может пользоваться приложением на iPhone (данные локальны, синхронизации нет). Выбран вариант «ящик»:
телефон (iOS-команда «Поделиться → В QuickDrop») отправляет запись в личный Cloudflare Worker, тот сразу запечатывает её
открытым ключом ПК и хранит шифротекст; QuickDrop на ПК опрашивает ящик и кладёт записи во «Входящие». Одностороннее
«телефон → ПК», чтения на телефоне нет. Подробный разбор и инструкции — `docs/ТЕЛЕФОН.md`.

## «Структура»
- `src/lib/mailbox/` — приём с телефона: `seal.ts` (запечатывание ECDH P-256 + HKDF + AES-GCM; один модуль и для Worker, и для
  приложения), `workerHandler.ts` (логика ящика как чистая функция над Request/Response и KV; в приложение не импортируется),
  `client.ts` (запросы ПК к ящику, `MailboxError`, `mailboxUrlError`), `inbox.ts` (`drainMailbox`, `drainMailboxNow`,
  `startMailbox`), `setup.ts` (`connectMailbox`, `renewMailboxKey`, тексты экрана), `phoneMessage.ts`.
- `worker/` — Cloudflare Worker: `src/index.ts` (тонкая точка входа), `wrangler.toml` (шаблон), `setup.mjs` (установка одной
  командой: вход, KV, deploy, токены → секреты Cloudflare). Секреты: `worker/tokens.local.txt`, `worker/wrangler.local.toml`, `.dev.vars` — в `.gitignore`.
- `src/test/mailboxKit.ts` — KV в памяти и «сеть» поверх настоящего обработчика; `src/lib/mailbox/live.test.ts` — живая
  проверка против `wrangler dev` (пропускается без `QD_MAILBOX_LIVE`).
- `views/settings/PhoneSection.tsx` — секция «Телефон» (`SwitchRow` перенесён из QuickCaptureSection в `Section.tsx`).

## «Модель данных» → настройки
- Группа «ящик с телефона (Tauri)»: `mailboxEnabled`, `mailboxUrl` (origin Worker), `mailboxToken` (токен ПК: читает/удаляет),
  `mailboxKey` (закрытый ключ ПК, JWK-строка). Все четыре в `PRIVATE_SETTINGS` и в `CLEARED_SETTINGS` («Удалить все данные»).
- `Item.source = 'share'` для записей с телефона (значение уже было в типе).

## «Правила кода» → Сеть (добавить пункт 3)
- (3) явно включённый приём с телефона (`mailboxEnabled`): `fetch` на `mailboxUrl` (https; http только localhost) токеном ПК —
  `lib/mailbox/client.ts`; опрос только в главном окне Tauri (раз в 5 мин и при возврате к окну, не чаще раза в 2 мин;
  мини-окно и веб-сборка не опрашивают). Наружу уходят только токен (заголовок Authorization) и идентификаторы записей;
  содержимое ПК в ящик не отправляет. Тесты сети не делают (`fetch` подменяется).

## «Контракты модулей» (кратко)
```ts
// lib/mailbox/seal.ts
generateMailboxKeyPair(): Promise<{ publicKey: string; privateKey: string }>   // публичный: 65 байт base64; приватный: JWK-строка
sealFor(publicKeyB64, plaintext): Promise<Envelope>;  openEnvelope(privateKeyJwk, envelope): Promise<Uint8Array>
// lib/mailbox/inbox.ts
drainMailbox(deps): Promise<MailboxReport>   // не бросает; порции по курсору after; удаляет из ящика только после сохранения
drainMailboxNow(quiet?): Promise<MailboxReport>;  startMailbox(): void   // из main.tsx, только Tauri, не мини-окно
// lib/mailbox/setup.ts
connectMailbox({ url, token, key }): Promise<{ url; key; keyCreated }>;  renewMailboxKey(cfg): Promise<string>
```
Конверт несёт `kid` — отпечаток открытого ключа ПК; `ping` отдаёт `keyId`; `drainMailbox` сверяет его со своим: не совпал — ошибка
без удаления чего-либо, совпал — записи с другим `kid` убираются (остаток прежнего ключа). Worker проверяет запись тем же
`parseExtensionMessage` (`lib/extensionMessage.ts`, без зависимостей; `extensionCapture.ts` реэкспортирует).
Дополнительно (по итогам отладки на iPhone): токен принимается заголовком `Authorization: Bearer`, запасным `X-QD-Token`, а для
`/v1/drop` ещё и полем `token` в теле POST или в адресе GET (iOS не всегда отправляет заголовки); запись принимается и через
`GET /v1/drop?token=…&kind=…&text=…` (text/url — последним параметром); `lenientPhoneMessage` прощает `v` текстом.
Протокол ящика: `GET /v1/ping`, `POST /v1/drop` (токен телефона, тело как у сообщения расширения: v=1, kind page|link|selection, url,
title, text; ≤ 1 МБ), `GET /v1/pending?after=<id>` (порция 10), `DELETE /v1/pending/<id>`, `PUT /v1/pubkey` (токен ПК). Запись в ящике
живёт 30 суток. Токены разные: токен телефона только кладёт.

## «Безопасность данных»
- Ящик запечатывает запись открытым ключом ПК при приёме и хранит только шифротекст; закрытый ключ — только в настройках
  ПК (не в копии). Оговорка: при приёме Cloudflare видит запись в памяти (шифрует ящик, а не телефон — Shortcuts не умеют AES).
- Нечитаемые записи (иной ключ) не удаляются, остаются до истечения срока; негодные по формату — удаляются.

# 0.2.5: архив стал корзиной, замена файла, скачивание (2026-11-19, ЖДЁТ подтверждения)

Пользователь: «архив переименуем в корзину, сохранив весь функционал архива, но добавим автоудаление через 30 дней.
А корзину удалим». Ниже — что в CLAUDE.md устареет.

## «Модель данных»
- «Схема Dexie — версия 3» → «версия 4»: v4 схему не меняет, upgrade переводит прежнюю корзину в новую (`lib/archiveTrash.ts:
  migrateToArchiveTrash`).
- `Item.status`: `archive` — **корзина** (раздел «Корзина», клавиша 4); `prevStatus` — откуда; новое `Item.archivedAt` — когда
  попала в корзину (ставят `setStatus(…,'archive')` и `createItem` со статусом archive, снимают выход из корзины и `unarchive`);
  от него автоочистка (`trashDays`, `purgeExpired`). Запись в корзине правится как обычная, на графе — по переключателю.
- Пункт «**Корзина.** `Item.deletedAt`…» заменить: `deletedAt` — прежняя корзина (до 0.2.5), новыми записями не ставится;
  обновление базы и импорт копии переводят её в `status: 'archive'` c `archivedAt = deletedAt`; архив без отметки получает
  `archivedAt` = момент переноса. Код чтения `deletedAt` (только чтение, `trashed`) оставлен для таких записей.
- Резервная копия: у записей `archivedAt`; `BACKUP_VERSION` остаётся 3; отсрочка `IMPORTED_TRASH_GRACE_DAYS` — по `archivedAt`;
  `ImportReport.trashed` — записи со status 'archive'.

## «Контракты модулей»
- repo: `emptyTrash` — все записи status 'archive' (+ legacy deletedAt); `purgeExpired` — по `archivedAt` (отметки нет —
  ставится now). Новое: `replaceItemFile(id, file): Promise<FileSnapshot>`, `removeItemFile(id): Promise<FileSnapshot>`,
  `restoreItemFile(snapshot): Promise<boolean>`, `type FileSnapshot` — замена/удаление файла записи с отменой
  (распознанный текст прежнего файла убирается; удаление делает запись «Текстом», пустой заголовок ← имя файла).
- actions: `actArchive` = «В корзину» (уже лежащие пропускаются), `actDelete` = `actArchive`, `actUnarchive` — «Восстановлено»;
  `actRestoreFromTrash` — archive → unarchive, legacy → прежнее; новое `actReplaceFile(item, file)`, `actRemoveFile(item)`.
  `saveBlob` — защита от повторов (`lib/downloadGuard.ts`, тот же файл не чаще раза в 3 с).
- `lib/dedupe.findDuplicateLinkIn`: запись в корзине (status 'archive') дублем не считается (расширение и ящик телефона
  иначе отклоняли бы удалённую страницу как «уже сохранено»).
- Распознавание: `isVisionBacklog` не берёт записи в корзине; результат не пишется, если файл записи за время задачи
  заменили или убрали (`ocr.ts: sameFile`); замена файла ставит `ocrAutoSkipAt` (новое вложение — только кнопкой).
- Поиск: `is:trash|корзина|deleted|…` — синонимы `is:archive` (`filter.status = 'archive'`); `filter.trashed` из строки больше не
  ставится.
- `View` без `'trash'`; `#/trash` открывает `#/archive`. `TrashView` удалён; `ItemsView` принимает `actions` (кнопки у заголовка).
- `ItemVariant` без `'trash'`. Новое: `lib/archiveTrash.ts` (`migrateToArchiveTrash`, `isInTrash`, `trashedAtOf`),
  `components/capture/libraryToggle.ts` («Сразу в базу знаний» включается от категории/тегов).

## «Горячие клавиши»
- `1`–`5`: Входящие, База знаний, Избранное, **Корзина**, Граф.
- В списке: `A` — в корзину (в корзине — восстановить), `Del` — в корзину; в корзине: `E` — восстановить, `Del` — навсегда.
- На графе: `A` — в корзину/из корзины, `Del` — в корзину (нода из корзины — удалить навсегда с вопросом, без сцены казни).

## «Платформы → Tauri»
- Обработчик скачиваний (`on_download`) ставится и в Windows: событие `download-finished` несёт `path`, toast «Сохранено в
  «Загрузки»: имя» с «Показать в папке» (`revealInExplorer`). Фраза «в Windows WebView2 скачивает сам» устарела.

## UI
- Детали записи: в шапке только действия (назад/закрыть, избранное, главное действие — «В базу знаний» у входящих,
  «Восстановить» в корзине, меню); тип, статус идеи и раздел — строкой над категорией и тегами.
