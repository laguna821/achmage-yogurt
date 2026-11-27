import type { GmailCodec } from './gmail'

type SecureStorage = {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend(): string
  encryptString(text: string): Buffer
  decryptString(bytes: Buffer): string
}

/** Electron's basic_text backend is not an OS-protected credential store. */
export function secureGmailCodec(storage: SecureStorage, platform = process.platform): GmailCodec {
  const available = () => storage.isEncryptionAvailable() && (platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend()))
  const requireStorage = () => { if (!available()) throw new Error('운영체제의 보안 저장소를 사용할 수 없습니다.') }
  return {
    available,
    encode: text => { requireStorage(); return Buffer.concat([Buffer.from([1]), storage.encryptString(text)]) },
    decode: bytes => { requireStorage(); if (bytes[0] !== 1) throw new Error('이전 인증 정보를 다시 연결하세요.'); return storage.decryptString(bytes.subarray(1)) },
  }
}
