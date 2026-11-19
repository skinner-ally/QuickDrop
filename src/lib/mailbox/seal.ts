/**
 * «Запечатывание» записи для ящика: ECDH P-256 (одноразовый ключ отправителя) → HKDF-SHA256 → AES-GCM.
 * Ящик (Cloudflare Worker) знает только публичный ключ ПК и потому может запечатать, но не открыть.
 * Приватный ключ (JWK) живёт в настройках ПК и в копию не попадает.
 *
 * Один модуль и для Worker, и для приложения: только WebCrypto, без DOM и без Node.
 */

export const SEAL_VERSION = 1
const HKDF_INFO = 'quickdrop-mailbox-v1'
const IV_BYTES = 12
const RAW_PUBLIC_BYTES = 65

/** Конверт, который лежит в ящике. Все поля — base64 (стандартный алфавит). */
export interface Envelope {
  v: typeof SEAL_VERSION
  /** Одноразовый открытый ключ отправителя (65 байт, несжатая точка P-256). */
  epk: string
  iv: string
  ct: string
  /** Отпечаток открытого ключа ПК, под который запечатано (16 hex). Позволяет отличить запись под прежним ключом. */
  kid?: string
}

export interface MailboxKeyPair {
  /** Открытый ключ: 65 байт в base64 — это уходит в ящик. */
  publicKey: string
  /** Закрытый ключ: JWK как JSON-строка — это остаётся на ПК. */
  privateKey: string
}

const encoder = new TextEncoder()

export function bytesToBase64(bytes: Uint8Array): string {
  // Кусками: String.fromCharCode.apply на большом массиве переполняет стек.
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Короткий отпечаток открытого ключа: первые 8 байт SHA-256 от 65 байт ключа, hex. */
export async function keyIdOf(publicKeyB64: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', base64ToBytes(publicKeyB64)))
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
}

function importPublic(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
}

/** Ключ шифрования из общего секрета; salt — открытый ключ отправителя, чтобы привязать ключ к конверту. */
async function deriveAesKey(secretBits: ArrayBuffer, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', secretBits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(HKDF_INFO) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Новая пара ключей для ПК. */
export async function generateMailboxKeyPair(): Promise<MailboxKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return { publicKey: bytesToBase64(raw), privateKey: JSON.stringify(jwk) }
}

/** Открытый ключ для ящика по закрытому (JWK содержит обе половины). Бросает на негодном ключе. */
export function publicKeyFromPrivate(privateKeyJwk: string): string {
  const jwk = JSON.parse(privateKeyJwk) as JsonWebKey
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('Ключ ПК повреждён')
  }
  const b64 = (s: string) => base64ToBytes(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='))
  const x = b64(jwk.x)
  const y = b64(jwk.y)
  if (x.length !== 32 || y.length !== 32) throw new Error('Ключ ПК повреждён')
  const raw = new Uint8Array(RAW_PUBLIC_BYTES)
  raw[0] = 4
  raw.set(x, 1)
  raw.set(y, 33)
  return bytesToBase64(raw)
}

/** Годится ли значение как открытый ключ ящика: 65 байт, точка лежит на кривой P-256. */
export async function isValidPublicKey(publicKeyB64: unknown): Promise<boolean> {
  if (typeof publicKeyB64 !== 'string' || publicKeyB64.length > 200) return false
  try {
    const raw = base64ToBytes(publicKeyB64)
    if (raw.length !== RAW_PUBLIC_BYTES || raw[0] !== 4) return false
    await importPublic(raw)
    return true
  } catch {
    return false
  }
}

/** Запечатать данные открытым ключом ПК. */
export async function sealFor(publicKeyB64: string, plaintext: Uint8Array<ArrayBuffer>): Promise<Envelope> {
  const recipient = await importPublic(base64ToBytes(publicKeyB64))
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const epk = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey))
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: recipient }, ephemeral.privateKey, 256)
  const key = await deriveAesKey(bits, epk)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: epk }, key, plaintext)
  return {
    v: SEAL_VERSION,
    epk: bytesToBase64(epk),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ct)),
    kid: await keyIdOf(publicKeyB64),
  }
}

/** Разбор чужого конверта: null, если форма не та. */
export function parseEnvelope(raw: unknown): Envelope | null {
  if (typeof raw !== 'object' || raw === null) return null
  const e = raw as Record<string, unknown>
  if (e.v !== SEAL_VERSION) return null
  if (typeof e.epk !== 'string' || typeof e.iv !== 'string' || typeof e.ct !== 'string') return null
  const out: Envelope = { v: SEAL_VERSION, epk: e.epk, iv: e.iv, ct: e.ct }
  if (typeof e.kid === 'string' && /^[0-9a-f]{16}$/.test(e.kid)) out.kid = e.kid
  return out
}

/** Открыть конверт закрытым ключом ПК (JWK-строка). Бросает, если ключ не тот или данные испорчены. */
export async function openEnvelope(privateKeyJwk: string, envelope: Envelope): Promise<Uint8Array> {
  const jwk = JSON.parse(privateKeyJwk) as JsonWebKey
  const priv = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const epk = base64ToBytes(envelope.epk)
  if (epk.length !== RAW_PUBLIC_BYTES) throw new Error('Неверный конверт')
  const sender = await importPublic(epk)
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: sender }, priv, 256)
  const key = await deriveAesKey(bits, epk)
  const iv = base64ToBytes(envelope.iv)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: epk }, key, base64ToBytes(envelope.ct))
  return new Uint8Array(plain)
}
