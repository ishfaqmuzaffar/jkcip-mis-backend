import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * TOTP secrets are stored only as AES-256-GCM ciphertext, the same scheme used
 * for Aadhaar numbers (see common/aadhaar.ts) but under its own key so the two
 * kinds of secret don't share a key.
 *
 * Key: MFA_ENCRYPTION_KEY in .env (64 hex chars = 32 bytes). Losing it makes
 * every user's stored secret unrecoverable — they'd need MFA cleared by an admin
 * and to set it up again. Back it up with the database.
 */
function key(): Buffer {
  const hex = process.env.MFA_ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('MFA_ENCRYPTION_KEY must be set to 64 hex characters (32 bytes)');
  }
  return Buffer.from(hex, 'hex');
}

export function encryptMfaSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decryptMfaSecret(stored: string): string {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1') throw new Error('Unknown MFA secret ciphertext format');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
