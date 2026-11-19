# tests-archive-trash

Задача: привести тесты в соответствие с выпуском 0.2.5 (корзина = status 'archive' + archivedAt, прежняя корзина deletedAt — только legacy),
добавить тесты апгрейда Dexie v3→v4, purgeExpired по archivedAt, setStatus/unarchive и archivedAt. Чистые typecheck и vitest.

Статус: готово

## Итог
`npm run typecheck` — чисто; `npx vitest run` — 101 файл, 2840 тестов прошли (1 expected fail, 1 skipped — как было).
src не менялся.

## Изменённые файлы (только тесты)
- src/db/db.test.ts — v1/v2 открываются как v4; v2: запись с deletedAt → archive (prevStatus, archivedAt = deletedAt). Новый тест v3→v4:
  deletedAt → archive c archivedAt = deletedAt (prevStatus — откуда; у удалённой из архива prevStatus сохраняется), архив без отметки
  получает «сейчас», исправная отметка не трогается, вне корзины archivedAt снимается, updatedAt у всех прежний, положения не переносятся повторно.
- src/db/repo.test.ts — emptyTrash (archive + legacy deletedAt), purgeExpired по archivedAt (граница включительно, выключенная очистка),
  починка отсутствующей/нулевой/будущей/NaN отметки (archivedAt = now, updatedAt не меняется, срок идёт от починки), legacy deletedAt;
  setStatus/unarchive ставят и снимают archivedAt; createItem со статусом archive ставит archivedAt.
- src/search/search.test.ts — is:trash и синонимы = status 'archive'; круг serializeFilter без trashed (+ отдельный тест: trashed пишется is:trash,
  читается как archive); searchItems: is:trash ищет корзину-архив, прежняя корзина скрыта.
- src/lib/graph/match.test.ts — is:trash = is:archive на графе.
- src/hooks/computeVisible.test.ts — прежняя корзина (deletedAt) — отдельный describe (фильтр trashed остался); новый describe для корзины-архива
  (раздел, is:trash из «Входящих» и «Избранного», индекс не перестраивается).
- src/lib/savedSearch.test.ts — без View 'trash'; корзина = раздел archive; viewForQuery('is:trash') → 'archive'.
- src/store/ui.test.ts — убран View 'trash'.
- src/lib/actions.test.ts — actDelete/actRestoreFromTrash/actPurge(Ask)/actEmptyTrash(Ask) на новой корзине (+ legacy-тесты deletedAt);
  actEmptyTrashAsk: число = archive из общего снимка + снимок прежней корзины; openItemInSection → 'archive'; actApplySearch/actSaveCurrentSearch.
  actDownloadMarkdown: второй вызов сдвинут по времени (новый lib/downloadGuard другого разработчика блокирует повтор того же файла).
- src/lib/exportImport.test.ts — полный цикл с archivedAt; sanitizeItem (deletedAt → archive, archivedAt: перенос/починка/снятие вне корзины);
  старая копия с deletedAt → archive; отсрочка IMPORTED_TRASH_GRACE_DAYS по archivedAt; копия v1: архив получает archivedAt при импорте, trashed: 1.
- src/lib/trashCleanup.test.ts, src/db/seed.test.ts — корзина через status archive.

## Найдено в src (не правилось)
- src/db/seed.ts (buildItems): демо-записи со status 'archive' (n 27–30) создаются без archivedAt. Отметку чинит purgeExpired, но при trashDays = 0
  он выходит сразу (repo.ts, `if (... days <= 0) return 0`) — тогда TrashMeta в ItemCard показывает «удалено» без даты.
- Корзина-архив по-прежнему участвует в распознавании (ocr.ts:118/250/516/780, ocrState.ts:75 проверяют только deletedAt): авто-распознавание
  может отправить в ИИ изображение записи, лежащей в корзине; CLAUDE.md: «запись в корзине не распознаётся». Также экспорт Markdown
  (markdownExport.ts:123), вики-ссылки (wikiLinks.ts:934), дубли ссылок (dedupe.ts:68) и linkItems (repo.ts) корзину-архив не исключают —
  если это задумано («сохранив функционал архива»), то только OCR выглядит спорно.
- src/hooks/computeVisible.ts:26–32 — ветка `trashed === true` недостижима (parseQuery больше не ставит trashed); не ошибка.
