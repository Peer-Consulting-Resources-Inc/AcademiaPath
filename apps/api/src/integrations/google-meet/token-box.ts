/**
 * AP-MEET-02: Google tokens at rest (the refresh token, the cached access token and the PKCE verifier of a pending
 * authorization) are sealed with AES-256-GCM under a 32-byte key derived with HKDF-SHA256 from MEET_TOKEN_KEY (at least
 * 64 hexadecimal characters, kept in Secret Manager / GitHub secrets, never in the database or the repository). Each
 * value has a fresh 96-bit IV and its purpose as additional authenticated data, so a value sealed for one purpose
 * cannot be read as another, and any change to it is detected. Format: `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** AP-MEET-03: Microsoft values have purposes of their own, so a Google value can never be read as a Microsoft one. */
export type TokenPurpose = 'refresh_token' | 'access_token' | 'code_verifier' | 'ms_refresh_token' | 'ms_access_token' | 'ms_code_verifier';

const VERSION = 'v1';
const SALT = Buffer.from('academiapath:google-meet', 'utf8');
const INFO = Buffer.from('token-box:v1', 'utf8');

/** The AES-256 key derived from MEET_TOKEN_KEY (hexadecimal, already validated by the configuration). */
export function deriveTokenKey(hex: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(hex, 'hex'), SALT, INFO, 32));
}

export function sealToken(key: Buffer, purpose: TokenPurpose, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

/** Throws when the value was sealed with another key or purpose, was changed, or is not a sealed value. */
export function openToken(key: Buffer, purpose: TokenPurpose, sealed: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Not a sealed token');
  const [, iv, tag, data] = parts as [string, string, string, string];
  const ivBytes = Buffer.from(iv, 'base64url');
  const tagBytes = Buffer.from(tag, 'base64url');
  if (ivBytes.length !== 12 || tagBytes.length !== 16) throw new Error('Not a sealed token');
  // A full 16-byte tag only (a truncated tag would weaken the integrity check).
  const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(purpose, 'utf8'));
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}
