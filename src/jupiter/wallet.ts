import { Keypair, Transaction, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

/**
 * Local Solana signer. The secret stays on this object and is used only to sign.
 * Phantom's "export private key" is the 64-byte secret key, base58-encoded.
 */
export class SolanaWallet {
  readonly publicKey: string;
  private readonly secret: Uint8Array;
  private readonly secretText: string;

  private constructor(secret: Uint8Array, secretText: string) {
    const keypair = Keypair.fromSecretKey(secret);
    this.publicKey = keypair.publicKey.toBase58();
    this.secret = secret;
    this.secretText = secretText;
  }

  static fromBase58(value: string): SolanaWallet {
    const trimmed = value.trim().replace(/^["']|["']$/g, "");
    let decoded: Uint8Array;
    try {
      decoded = bs58.decode(trimmed);
    } catch {
      throw new Error("SOLANA_PRIVATE_KEY is not valid base58");
    }
    const secret = decoded.length === 64 ? decoded : decoded.length === 32 ? Keypair.fromSeed(decoded).secretKey : null;
    if (!secret) throw new Error("SOLANA_PRIVATE_KEY must be a 32-byte seed or a 64-byte Phantom secret key");
    return new SolanaWallet(secret, trimmed);
  }

  /** Values that must be stripped if they ever appear in a log line. */
  redactions(): string[] {
    return this.secretText.length > 8 ? [this.secretText] : [];
  }

  sign(transactionBase64: string): string {
    const bytes = Buffer.from(transactionBase64, "base64");
    const keypair = Keypair.fromSecretKey(this.secret);
    try {
      const versioned = VersionedTransaction.deserialize(bytes);
      versioned.sign([keypair]);
      return Buffer.from(versioned.serialize()).toString("base64");
    } catch {
      const legacy = Transaction.from(bytes);
      legacy.partialSign(keypair);
      return legacy.serialize().toString("base64");
    }
  }

  toJSON(): { publicKey: string } {
    return { publicKey: this.publicKey };
  }
}
