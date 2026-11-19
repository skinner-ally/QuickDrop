import { handleRequest, type MailboxEnv } from '../../src/lib/mailbox/workerHandler'

/**
 * Точка входа Cloudflare Worker «ящик QuickDrop». Вся логика — в src/lib/mailbox/workerHandler.ts
 * (там же её тесты); здесь только подключение к Cloudflare и защита от неожиданных сбоев.
 */
export default {
  async fetch(request: Request, env: MailboxEnv): Promise<Response> {
    try {
      return await handleRequest(request, env)
    } catch {
      // Подробности наружу не отдаются: в ответе не должно быть ни токенов, ни содержимого записей.
      return new Response(JSON.stringify({ ok: false, error: 'Внутренняя ошибка ящика' }), {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
      })
    }
  },
}
