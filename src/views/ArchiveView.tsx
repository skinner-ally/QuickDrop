import { Icon } from '@/components/icons'
import { EmptyState } from '@/components/items/EmptyState'
import { Button } from '@/components/ui/button'
import { useSettings } from '@/db/settings'
import { useCounts } from '@/hooks/useItems'
import { actEmptyTrashAsk } from '@/lib/actions'
import { trashDaysLabel } from '@/lib/trash'
import { useUi } from '@/store/ui'
import { DEFAULT_SETTINGS } from '@/types'
import { ItemsView } from './ItemsView'

/**
 * Раздел «Корзина» (с 0.2.5 — бывший архив, status 'archive'): записи правятся, видны на графе по переключателю,
 * «Восстановить» возвращает туда, откуда они пришли; через trashDays после попадания сюда удаляются окончательно.
 */
export function ArchiveView() {
  const settings = useSettings()
  const trashDays = settings?.trashDays ?? DEFAULT_SETTINGS.trashDays
  const count = useCounts().archive
  const setView = useUi((s) => s.setView)
  const autoPurge = trashDays > 0

  return (
    <ItemsView
      title="Корзина"
      subtitle={
        // Пока настройки не прочитаны, срок неизвестен — пояснение не показываем, чтобы не мигало.
        settings && (
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span>
              {autoPurge
                ? `Записи удаляются окончательно через ${trashDaysLabel(trashDays)} после попадания в корзину`
                : 'Автоочистка выключена'}
            </span>
            <button
              type="button"
              className="rounded-sm text-foreground underline underline-offset-2 outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:py-2.5"
              onClick={() => setView('settings')}
            >
              Изменить срок
            </button>
          </p>
        )
      }
      actions={
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 hover:text-destructive pointer-coarse:h-9"
          disabled={count === 0}
          onClick={() => void actEmptyTrashAsk()}
        >
          <Icon name="trash" />
          Очистить корзину
        </Button>
      }
      base={{ status: 'archive' }}
      variant="archive"
      emptyState={
        <EmptyState
          icon="trash"
          title="Корзина пуста"
          description={
            autoPurge
              ? `Удалённые записи лежат здесь ${trashDaysLabel(trashDays)}: их можно править и восстановить, затем они удаляются окончательно.`
              : 'Удалённые записи лежат здесь, пока вы не очистите корзину. Их можно править и восстановить.'
          }
        />
      }
    />
  )
}
