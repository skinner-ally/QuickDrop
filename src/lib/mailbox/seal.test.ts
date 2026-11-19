import { describe, expect, it } from 'vitest'
import {
  base64ToBytes,
  bytesToBase64,
  generateMailboxKeyPair,
  isValidPublicKey,
  openEnvelope,
  parseEnvelope,
  publicKeyFromPrivate,
  sealFor,
} from './seal'

const enc = new TextEncoder()
const dec = new TextDecoder()

describe('seal: запечатать и открыть', () => {
  it('возвращает исходный текст, включая кириллицу', async () => {
    const pair = await generateMailboxKeyPair()
    const env = await sealFor(pair.publicKey, enc.encode('Привет, телефон! 🎈'))
    expect(dec.decode(await openEnvelope(pair.privateKey, env))).toBe('Привет, телефон! 🎈')
  })

  it('шифротекст не содержит открытого текста, а каждый конверт уникален', async () => {
    const pair = await generateMailboxKeyPair()
    const a = await sealFor(pair.publicKey, enc.encode('секретная заметка'))
    const b = await sealFor(pair.publicKey, enc.encode('секретная заметка'))
    expect(a.ct).not.toBe(b.ct)
    expect(a.epk).not.toBe(b.epk)
    expect(JSON.stringify(a)).not.toContain('секретная')
  })

  it('чужой ключ не открывает', async () => {
    const mine = await generateMailboxKeyPair()
    const other = await generateMailboxKeyPair()
    const env = await sealFor(mine.publicKey, enc.encode('x'))
    await expect(openEnvelope(other.privateKey, env)).rejects.toThrow()
  })

  it('испорченный шифротекст и подменённый ключ отправителя не открываются', async () => {
    const pair = await generateMailboxKeyPair()
    const env = await sealFor(pair.publicKey, enc.encode('данные'))
    const bytes = base64ToBytes(env.ct)
    bytes[0] = bytes[0]! ^ 1
    await expect(openEnvelope(pair.privateKey, { ...env, ct: bytesToBase64(bytes) })).rejects.toThrow()
    const stranger = await generateMailboxKeyPair()
    await expect(openEnvelope(pair.privateKey, { ...env, epk: stranger.publicKey })).rejects.toThrow()
  })

  it('большая запись (около 900 КБ) проходит', async () => {
    const pair = await generateMailboxKeyPair()
    const big = new Uint8Array(900_000).fill(7)
    const out = await openEnvelope(pair.privateKey, await sealFor(pair.publicKey, big))
    expect(out.length).toBe(big.length)
    expect(out[123_456]).toBe(7)
  })
})

describe('seal: ключи', () => {
  it('открытый ключ выводится из закрытого и совпадает с созданным', async () => {
    const pair = await generateMailboxKeyPair()
    expect(publicKeyFromPrivate(pair.privateKey)).toBe(pair.publicKey)
  })

  it('мусор вместо закрытого ключа бросает понятную ошибку', () => {
    expect(() => publicKeyFromPrivate('{"kty":"RSA"}')).toThrow('Ключ ПК повреждён')
    expect(() => publicKeyFromPrivate('не json')).toThrow()
  })

  it('isValidPublicKey принимает настоящий ключ и отвергает остальное', async () => {
    const pair = await generateMailboxKeyPair()
    expect(await isValidPublicKey(pair.publicKey)).toBe(true)
    expect(await isValidPublicKey('AAAA')).toBe(false)
    expect(await isValidPublicKey(42)).toBe(false)
    expect(await isValidPublicKey(bytesToBase64(new Uint8Array(65).fill(4)))).toBe(false) // не на кривой
  })

  it('parseEnvelope проверяет форму', () => {
    expect(parseEnvelope({ v: 1, epk: 'a', iv: 'b', ct: 'c' })).toEqual({ v: 1, epk: 'a', iv: 'b', ct: 'c' })
    expect(parseEnvelope({ v: 2, epk: 'a', iv: 'b', ct: 'c' })).toBeNull()
    expect(parseEnvelope({ v: 1, epk: 'a' })).toBeNull()
    expect(parseEnvelope(null)).toBeNull()
  })
})
