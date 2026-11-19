/**
 * Доменная модель QuickDrop. Единственный источник истины для типов данных.
 * Менять только осознанно: от этих типов зависят БД, поиск, экспорт и UI.
 */

export const ITEM_TYPES = ['text', 'link', 'code', 'idea', 'file', 'image'] as const
export type ItemType = (typeof ITEM_TYPES)[number]

/**
 * Жизненный цикл записи:
 *  inbox   — входящий поток, запись ещё не разобрана;
 *  library — постоянная база знаний (запись обработана);
 *  archive — убрано с глаз, но не удалено.
 */
export const ITEM_STATUSES = ['inbox', 'library', 'archive'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

export const ITEM_SOURCES = ['manual', 'paste', 'drop', 'import', 'demo', 'extension', 'share'] as const
export type ItemSource = (typeof ITEM_SOURCES)[number]

/** Метаданные страницы, извлечённые по ссылке. */
export interface LinkMeta {
  title?: string
  description?: string
  siteName?: string
  /** URL картинки-превью (og:image). */
  image?: string
  /** URL favicon. */
  favicon?: string
  /** Чем закончилась попытка извлечения. */
  status: 'pending' | 'ok' | 'failed'
  fetchedAt?: number
}

/** Результат необязательной LLM-обработки (не часть MVP, поле зарезервировано). */
export interface AiMeta {
  summary?: string
  suggestedTitle?: string
  suggestedTags?: string[]
  model?: string
  generatedAt?: number
}

export interface Item {
  /** crypto.randomUUID() */
  id: string
  type: ItemType
  /** Заголовок. Может быть пустым — тогда UI показывает производный (см. lib/itemTitle). */
  title: string
  /**
   * Основное содержимое: текст заметки/идеи, исходник кода,
   * либо комментарий к ссылке/файлу/изображению.
   */
  content: string

  /** Только для type === 'link'. */
  url?: string
  linkMeta?: LinkMeta

  /** Только для type === 'code': идентификатор языка ('ts', 'python', ...). */
  language?: string

  /** Для type === 'file' | 'image': ссылка на запись в таблице files. */
  fileId?: string
  fileName?: string
  fileSize?: number
  mimeType?: string

  categoryId: string | null
  /** Имена тегов в нижнем регистре, без '#', без дубликатов. */
  tags: string[]
  /** id связанных записей. Связи двунаправленные — поддерживаются репозиторием. */
  links: string[]

  /** 'archive' — запись в корзине (с 0.2.5 раздел «Архив» называется «Корзина» и очищается через trashDays). */
  status: ItemStatus
  /** Статус до корзины — чтобы «Восстановить» возвращало туда же. */
  prevStatus?: Exclude<ItemStatus, 'archive'>
  /**
   * Когда запись попала в корзину (status = 'archive'); от него считается автоочистка (trashDays). Ставит и снимает
   * repo.setStatus/unarchive; у записи вне корзины поля нет.
   */
  archivedAt?: number
  /** 0 | 1, а не boolean: IndexedDB не индексирует boolean. */
  favorite: 0 | 1

  source: ItemSource
  createdAt: number
  updatedAt: number
  /** Когда запись перенесена из inbox в library. */
  processedAt?: number

  ai?: AiMeta
  /** Статус идеи (только при type === 'idea'); нет поля — «новая». Хранится и при смене типа: вернули тип — статус на месте. */
  ideaStatus?: IdeaStatus

  /**
   * Текст, извлечённый из вложения (PDF с текстовым слоем, распознанная картинка). Участвует в поиске.
   * Не входит в ItemPatch: пишут только repo.setOcrText и repo.setVisionText, updatedAt при этом не меняется.
   */
  ocrText?: string
  /** Когда текст извлекался в последний раз, в т.ч. безрезультатно (ocrAt есть, ocrText нет). */
  ocrAt?: number
  /**
   * Когда вложение в последний раз пробовали распознать моделью со зрением (успешно, без текста или с
   * неустранимой ошибкой). Поля нет — не пробовали. Пишут только repo.setVisionText и repo.markVisionTried;
   * updatedAt не меняется.
   */
  ocrVisionAt?: number
  /**
   * Текст убрал пользователь («Очистить» или правка до пустого). Отличает такую запись от скана: PDF со
   * слоем без текста иначе выглядел бы как скан и ушёл бы в ИИ. Пишут только repo.clearOcrText (ставит),
   * setOcrText и setVisionText (снимают). updatedAt не меняется.
   */
  ocrClearedAt?: number
  /**
   * Автораспознавание эту запись не берёт: пользователь отменил распознавание или запись пришла импортом.
   * Ручная кнопка «Распознать» работает. Пишет только repo.markVisionAutoSkip; updatedAt не меняется.
   */
  ocrAutoSkipAt?: number
  /**
   * Прежняя корзина (до 0.2.5). Новые записи это поле не получают: обновление базы (Dexie v4) и импорт копии
   * переводят такие записи в status 'archive' с archivedAt = deletedAt. Код чтения оставлен для старых копий.
   */
  deletedAt?: number
}

/** Бинарное содержимое файла/изображения. Хранится отдельно, чтобы списки были лёгкими. */
export interface StoredFile {
  id: string
  itemId: string
  blob: Blob
  /** Уменьшенное превью (только для изображений), до ~480px по большей стороне. */
  thumb?: Blob
  name: string
  mimeType: string
  size: number
  createdAt: number
}

/** Точка в мировых координатах графа: центр ноды, px при масштабе 100 %. */
export interface GraphPoint {
  x: number
  y: number
}

/** Сохранённое положение ноды графа. id — id записи. */
export interface NodePosition extends GraphPoint {
  id: string
}

/** Сохранённый поиск: строка запроса с операторами (см. search.serializeFilter). */
export interface SavedSearch {
  id: string
  name: string
  query: string
  order: number
  createdAt: number
}

export const SAVED_SEARCH_NAME_MAX = 60
export const SAVED_SEARCH_QUERY_MAX = 2000

export const CATEGORY_COLORS = [
  'slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink',
] as const
export type CategoryColor = (typeof CATEGORY_COLORS)[number]

export interface Category {
  id: string
  name: string
  color: CategoryColor
  order: number
  createdAt: number
}

export const THEMES = ['system', 'light', 'dark'] as const
export const SCENE_PREFS = ['auto', 'meadow', 'autumn', 'paper', 'winter', 'classic'] as const
export type ScenePref = (typeof SCENE_PREFS)[number]
export const FONT_PREFS = ['round', 'plain', 'soft', 'pixel'] as const
export type FontPref = (typeof FONT_PREFS)[number]
export const BACKUP_PERIODS = ['off', 'daily', 'weekly'] as const
export type BackupPeriod = (typeof BACKUP_PERIODS)[number]

/** Ключи таблицы meta (key-value настройки). */
export interface Settings {
  /** Демоданные уже были загружены (чтобы не засевать повторно). */
  seeded: boolean
  theme: 'system' | 'light' | 'dark'
  /** Автоматически подтягивать заголовок страницы по ссылке. */
  autoFetchLinkTitle: boolean
  /**
   * Необязательный CORS-прокси для веб-версии, шаблон с {url}.
   * Пусто = не использовать (по умолчанию: адреса ссылок не уходят третьим лицам).
   */
  linkProxyUrl: string
  /** Глобальная горячая клавиша (только Tauri), формат Tauri: 'CommandOrControl+Shift+Space'. */
  globalShortcut: string
  /** Необязательная LLM-интеграция (OpenAI-совместимый API: OpenAI, DeepSeek, ...). */
  aiEnabled: boolean
  aiBaseUrl: string
  aiApiKey: string
  aiModel: string

  /** Сцена оформления. 'auto' — по календарю (дек–фев winter, сен–ноя autumn, иначе meadow). */
  scene: ScenePref
  /** Шрифт текста; действует только в пиксельных сценах. */
  font: FontPref
  /** Живой фон графа. */
  ambient: boolean

  /** Через сколько дней запись в корзине удаляется окончательно. 0 — не очищать автоматически. */
  trashDays: number

  /** Папка автоматических резервных копий (только Tauri). Пусто — не выбрана. */
  backupDir: string
  backupEvery: BackupPeriod
  /** Сколько последних автоматических копий хранить. */
  backupKeep: number
  /** Когда сделана последняя автоматическая копия (мс), 0 — ни разу. */
  backupLastAt: number
  /** Папка экспорта в Markdown (только Tauri). Пусто — не выбрана. */
  mdExportDir: string

  /**
   * Распознавать текст на новых картинках и сканах автоматически (нужен включённый ИИ):
   * изображение отправляется на aiBaseUrl.
   */
  aiAutoOcr: boolean
  /**
   * Когда включили автораспознавание (мс). Автоматически распознаются только записи, созданные
   * не раньше этого момента.
   */
  aiAutoOcrSince: number
  /** Модель со зрением для распознавания. Пусто — использовать aiModel. */
  aiVisionModel: string

  /**
   * Этап 7 (Tauri). Крестик главного окна прячет его в трей, а не завершает приложение.
   * По умолчанию выключено: без ведома пользователя закрытие ведёт себя как раньше.
   */
  closeToTray: boolean
  /**
   * Этап 7 (Tauri). Глобальное сочетание из другой программы открывает мини-окно быстрой записи;
   * выключено — поднимается главное окно с диалогом добавления.
   */
  captureWindow: boolean
  /** Приём записей от расширения браузера (локальный сервер на 127.0.0.1). */
  extEnabled: boolean
  extPort: number
  /** Секрет для расширения браузера; создаётся при первом включении. */
  extToken: string

  /** Приём записей с телефона из облачного ящика (Tauri): QuickDrop сам опрашивает ящик по адресу mailboxUrl. */
  mailboxEnabled: boolean
  /** Адрес ящика (Cloudflare Worker), только origin. */
  mailboxUrl: string
  /** Токен ПК: читает и удаляет записи в ящике (телефон хранит другой токен — он только кладёт). */
  mailboxToken: string
  /** Закрытый ключ ПК (JWK как строка): открывает записи, запечатанные ящиком. Не покидает компьютер. */
  mailboxKey: string
}

export const DEFAULT_SETTINGS: Settings = {
  seeded: false,
  theme: 'system',
  autoFetchLinkTitle: true,
  linkProxyUrl: '',
  globalShortcut: 'CommandOrControl+Shift+Space',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  scene: 'auto',
  font: 'round',
  ambient: true,
  trashDays: 30,
  backupDir: '',
  backupEvery: 'off',
  backupKeep: 10,
  backupLastAt: 0,
  mdExportDir: '',
  aiAutoOcr: false,
  aiAutoOcrSince: 0,
  aiVisionModel: '',
  closeToTray: false,
  captureWindow: true,
  extEnabled: false,
  extPort: 47821,
  extToken: '',
  mailboxEnabled: false,
  mailboxUrl: '',
  mailboxToken: '',
  mailboxKey: '',
}

export interface MetaRecord {
  key: string
  value: unknown
}

/** Данные для создания записи: всё необязательное репозиторий заполняет сам. */
export interface NewItemInput {
  type: ItemType
  title?: string
  content?: string
  url?: string
  language?: string
  categoryId?: string | null
  tags?: string[]
  status?: ItemStatus
  favorite?: boolean
  source?: ItemSource
  /** Для file/image: сам файл; репозиторий сохранит его и сделает превью. */
  file?: File | Blob
  fileName?: string
  /** Описание, предложенное ИИ ещё в форме добавления (кладётся в `Item.ai`, показывается как «Кратко»). */
  ai?: AiMeta
}

/** Поля записи, которые можно править через updateItem. */
export type ItemPatch = Partial<
  Pick<Item, 'type' | 'title' | 'content' | 'url' | 'linkMeta' | 'language' | 'categoryId' | 'tags' | 'ai' | 'ideaStatus'>
>

/** Состояния идеи: новая → в работе → сделана; отложена — пока не нужна. У записи без поля — «новая». */
export const IDEA_STATUSES = ['new', 'active', 'done', 'later'] as const
export type IdeaStatus = (typeof IDEA_STATUSES)[number]
export const IDEA_STATUS_LABEL: Record<IdeaStatus, string> = {
  new: 'Новая',
  active: 'В работе',
  done: 'Сделана',
  later: 'Отложена',
}
/** Статус идеи с учётом умолчания; у записи другого типа — undefined. */
export function ideaStatusOf(item: Pick<Item, 'type' | 'ideaStatus'>): IdeaStatus | undefined {
  return item.type === 'idea' ? (item.ideaStatus ?? 'new') : undefined
}

/** Фильтры списков. Все поля необязательны и комбинируются по И. */
export interface ItemFilter {
  status?: ItemStatus | ItemStatus[]
  types?: ItemType[]
  /** null = «без категории». */
  categoryId?: string | null
  /** Запись должна содержать все перечисленные теги. */
  tags?: string[]
  favorite?: boolean
  /** Без тегов и без категории. */
  untagged?: boolean
  /** Только идеи с одним из этих статусов (записи других типов не проходят). Пустой массив — без ограничения. */
  ideaStatuses?: IdeaStatus[]
  /** Диапазон по createdAt (включительно). */
  from?: number
  to?: number
  /** Корзина: true — только записи в корзине; false или не задано — только записи вне корзины. */
  trashed?: boolean
}

export type SortMode = 'newest' | 'oldest' | 'updated' | 'title'
