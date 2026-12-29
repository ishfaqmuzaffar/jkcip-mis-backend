import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * Aadhaar numbers are personal data under DPDPA 2023. They are stored only as
 * AES-256-GCM ciphertext; duplicate checks use a keyed hash, and the API only
 * ever returns the last four digits.
 *
 * Key: AADHAAR_ENCRYPTION_KEY in .env (64 hex chars = 32 bytes). Losing it
 * makes stored numbers unrecoverable, so back it up with the database backups.
 */
function key(): Buffer {
  const hex = process.env.AADHAAR_ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('AADHAAR_ENCRYPTION_KEY must be set to 64 hex characters (32 bytes)');
  }
  return Buffer.from(hex, 'hex');
}

/** Digits only; returns null for empty input and rejects anything that is not 12 digits. */
export function normalizeAadhaar(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const digits = String(raw).replace(/[\s-]/g, '');
  if (!digits) return null;
  if (!/^\d{12}$/.test(digits)) throw new BadRequestException('Aadhaar number must be 12 digits');
  return digits;
}

export function encryptAadhaar(aadhaar: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(aadhaar, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decryptAadhaar(stored: string): string {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1') throw new Error('Unknown Aadhaar ciphertext format');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** Keyed hash used to find duplicates without decrypting every record. */
export function hashAadhaar(aadhaar: string): string {
  return createHmac('sha256', createHash('sha256').update(key()).digest()).update(aadhaar).digest('hex');
}

/** The three columns to store for an Aadhaar number (or all null to clear it). */
export function aadhaarColumns(raw?: string | null) {
  const n = normalizeAadhaar(raw);
  if (!n) return { aadhaarNumber: null, aadhaarHash: null, aadhaarLast4: null };
  return { aadhaarNumber: encryptAadhaar(n), aadhaarHash: hashAadhaar(n), aadhaarLast4: n.slice(-4) };
}

/** Removes the ciphertext and hash from a beneficiary before it leaves the API. */
export function stripAadhaar<T extends Record<string, any>>(row: T): Omit<T, 'aadhaarNumber' | 'aadhaarHash'> & { aadhaarMasked: string | null } {
  if (!row) return row as any;
  const { aadhaarNumber, aadhaarHash, ...rest } = row;
  return { ...rest, aadhaarMasked: row.aadhaarLast4 ? `XXXX-XXXX-${row.aadhaarLast4}` : null } as any;
}
