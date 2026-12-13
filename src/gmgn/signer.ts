import crypto from "node:crypto";

export type SignAlgorithm = "Ed25519" | "RSA-SHA256";

/** Unix seconds must be within ±5s. client_id is a one-time UUID (replay window 7s). */
export function buildAuthQuery(nowMs = Date.now()): { timestamp: number; client_id: string } {
  return {
    timestamp: Math.floor(nowMs / 1000),
    client_id: crypto.randomUUID(),
  };
}

/**
 * Message signed for /v1/trade/* :
 * `{subPath}:{sortedQuery}:{rawBody}:{timestamp}`
 * Query keys are sorted. Values are encodeURIComponent'd, matching gmgn-cli 1.6.6.
 */
export function buildMessage(
  subPath: string,
  queryParams: Record<string, string | number | string[]>,
  body: string,
  timestamp: number,
): string {
  const sortedQs = Object.keys(queryParams)
    .sort()
    .flatMap((key) => {
      const encodedKey = encodeURIComponent(key);
      const value = queryParams[key];
      if (Array.isArray(value)) {
        return [...value].sort().map((item) => `${encodedKey}=${encodeURIComponent(item)}`);
      }
      return [`${encodedKey}=${encodeURIComponent(String(value))}`];
    })
    .join("&");
  return `${subPath}:${sortedQs}:${body}:${timestamp}`;
}

export function detectAlgorithm(pem: string): SignAlgorithm {
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType === "ed25519") return "Ed25519";
  if (key.asymmetricKeyType === "rsa") return "RSA-SHA256";
  throw new Error(`Unsupported key type: ${key.asymmetricKeyType ?? "unknown"}`);
}

export function sign(message: string, privateKeyPem: string, algorithm: SignAlgorithm = detectAlgorithm(privateKeyPem)): string {
  const msgBuf = Buffer.from(message, "utf8");
  if (algorithm === "Ed25519") {
    return crypto.sign(null, msgBuf, privateKeyPem).toString("base64");
  }
  return crypto
    .sign("sha256", msgBuf, {
      key: privateKeyPem,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    })
    .toString("base64");
}

export function verifyEd25519(message: string, signatureB64: string, publicKeyPem: string): boolean {
  return crypto.verify(null, Buffer.from(message, "utf8"), publicKeyPem, Buffer.from(signatureB64, "base64"));
}
