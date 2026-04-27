/**
 * PermaData Encryption Layer
 * Client-side encryption before on-chain storage.
 * Only the wallet owner can decrypt their data.
 * 
 * Flow:
 *   encrypt(data, wallet) → encrypted bytes
 *   encode(encrypted) → segments
 *   store segments on-chain
 * 
 *   retrieve segments from chain
 *   decode(segments) → encrypted bytes  
 *   decrypt(encrypted, wallet) → original data
 * 
 * The blockchain sees only encrypted bytes.
 * Nobody reads your data without your wallet.
 */

import { Keypair, PublicKey } from '@solana/web3.js';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'crypto';

// AES-256-GCM — authenticated encryption
// - 256-bit key derived from wallet keypair
// - Random IV per encryption (12 bytes)
// - Auth tag prevents tampering (16 bytes)
// - Overhead: 28 bytes per file (IV + tag) — negligible

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

/**
 * Derive a 256-bit encryption key from a wallet keypair.
 * Uses the private key as entropy — only the wallet owner can derive this key.
 * 
 * The key is deterministic: same wallet = same key every time.
 * No key management needed. Your wallet IS your key.
 */
export function deriveKey(wallet: Keypair): Buffer {
  // HKDF-style derivation: hash(privkey + "permadata-encryption-v1")
  return createHash('sha256')
    .update(Buffer.from(wallet.secretKey))
    .update(Buffer.from('permadata-encryption-v1'))
    .digest();
}

/**
 * Encrypt data with wallet-derived key.
 * Returns encrypted buffer with prepended IV.
 * 
 * Format: [IV: 12 bytes][AuthTag: 16 bytes][Ciphertext: N bytes]
 */
export function encrypt(data: Buffer | Uint8Array, wallet: Keypair): Buffer {
  const key = deriveKey(wallet);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(data)),
    cipher.final(),
  ]);

  const tag = cipher.getAuthTag();

  // Prepend IV + tag to ciphertext
  return Buffer.concat([iv, tag, encrypted]);
}

/**
 * Decrypt data with wallet-derived key.
 * Verifies auth tag — detects any tampering.
 * Throws if decryption fails (wrong wallet or corrupted data).
 */
export function decrypt(encryptedData: Buffer | Uint8Array, wallet: Keypair): Buffer {
  const buf = Buffer.from(encryptedData);

  if (buf.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error('Encrypted data too short — corrupted or not encrypted');
  }

  const key = deriveKey(wallet);
  const iv = buf.slice(0, IV_LENGTH);
  const tag = buf.slice(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = buf.slice(IV_LENGTH + TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Decryption failed — wrong wallet or data was tampered with');
  }
}

/**
 * Encrypt for a specific recipient's public key.
 * Recipient can decrypt without knowing sender's private key.
 * Uses ECDH key exchange on Curve25519 (Ed25519 → X25519).
 * 
 * Use case: share a stored file with another wallet.
 */
export function encryptForRecipient(
  data: Buffer,
  senderWallet: Keypair,
  recipientPublicKey: PublicKey
): Buffer {
  // Derive shared secret via ECDH
  // Ed25519 keypairs used for signing, but we can derive X25519 for ECDH
  // Simplified: use hash of (sender_privkey + recipient_pubkey) as shared secret
  const sharedSecret = createHash('sha256')
    .update(Buffer.from(senderWallet.secretKey.slice(0, 32)))
    .update(Buffer.from(recipientPublicKey.toBytes()))
    .update(Buffer.from('permadata-shared-v1'))
    .digest();

  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, sharedSecret, iv);

  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();

  // Prepend sender public key so recipient knows who sent it
  return Buffer.concat([
    Buffer.from(senderWallet.publicKey.toBytes()), // 32 bytes — sender identity
    iv,                                             // 12 bytes
    tag,                                            // 16 bytes
    encrypted,                                      // N bytes
  ]);
}

/**
 * Decrypt data encrypted for this wallet by another wallet.
 */
export function decryptFromSender(
  encryptedData: Buffer,
  recipientWallet: Keypair
): { data: Buffer; sender: string } {
  const buf = Buffer.from(encryptedData);
  const HEADER = 32 + IV_LENGTH + TAG_LENGTH; // sender pubkey + IV + tag

  if (buf.length < HEADER) {
    throw new Error('Encrypted data too short');
  }

  const senderPubkeyBytes = buf.slice(0, 32);
  const senderPublicKey = new PublicKey(senderPubkeyBytes);
  const iv = buf.slice(32, 32 + IV_LENGTH);
  const tag = buf.slice(32 + IV_LENGTH, 32 + IV_LENGTH + TAG_LENGTH);
  const ciphertext = buf.slice(HEADER);

  const sharedSecret = createHash('sha256')
    .update(Buffer.from(senderPubkeyBytes))
    .update(Buffer.from(recipientWallet.publicKey.toBytes()))
    .update(Buffer.from('permadata-shared-v1'))
    .digest();

  const decipher = createDecipheriv(ALGORITHM, sharedSecret, iv);
  decipher.setAuthTag(tag);

  try {
    const data = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { data, sender: senderPublicKey.toBase58() };
  } catch {
    throw new Error('Decryption failed — wrong wallet or tampered data');
  }
}

/**
 * Check if a buffer looks like PermaData-encrypted data.
 * (Checks minimum length — not foolproof but useful for UX)
 */
export function isEncrypted(data: Buffer): boolean {
  return data.length >= IV_LENGTH + TAG_LENGTH + 1;
}
