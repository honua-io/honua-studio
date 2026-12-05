import { createHash } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",")}}`;
}

// Ephemeral fixture identity. Never a release key or evidence of a hosted model.
export function createFixtureTranscriptSigner() {
  const { secretKey, publicKey } = ml_dsa65.keygen();
  const rawKey = Buffer.from(publicKey);
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const keyId = `studio-fixture-${digest(rawKey).slice(0, 16)}`;
  const manifest = {
    requiredForCertification: true,
    keys: [
      {
        keyId,
        algorithm: "ML-DSA-65",
        publicKey: rawKey.toString("base64"),
        fingerprint: `sha256:${digest(rawKey)}`,
        revoked: false,
      },
    ],
  };
  function signFields(fields) {
    const schemaVersion = "honua.studio-ai.transcript.v2";
    const canonicalization = "honua-canonical-json-v1";
    const digestAlgorithm = "sha-256";
    const transcript = Buffer.from(canonical({ ...fields, schemaVersion, canonicalization, digestAlgorithm, keyId }));
    return {
      schemaVersion,
      canonicalization,
      digestAlgorithm,
      signatureAlgorithm: "ML-DSA-65",
      keyId,
      canonicalTranscript: transcript.toString("base64"),
      transcriptDigest: digest(transcript),
      signature: Buffer.from(ml_dsa65.sign(transcript, secretKey)).toString("base64"),
    };
  }
  return {
    manifest,
    signFields,
    sign(request, events) {
      const issuedAt = new Date();
      const provenance = signFields({
        ...request.certification,
        provider: request.provider ?? "byom-preview",
        model: events.find((event) => event.type === "messageStart")?.model,
        issuedAt: issuedAt.toISOString(),
        expiresAt: new Date(issuedAt.valueOf() + 60_000).toISOString(),
        request: Buffer.from(JSON.stringify(request)).toString("base64"),
        providerEvents: Buffer.from(JSON.stringify(events)).toString("base64"),
      });
      return { type: "transcriptProvenance", provenance };
    },
  };
}
