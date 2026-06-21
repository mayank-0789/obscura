import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { getAttestationPublicKey } from "@/lib/attestation";

// Public: merchants fetch this deployment's attestation public key to set as
// `obscuraAttestationPublicKey` in the merchant SDK. Derived from the secret so
// it always matches what x402/sign signs with. No auth — it's a public key.
export function GET() {
  return apiOk({
    publicKey: getAttestationPublicKey(env.OBSCURA_ATTESTATION_SECRET),
    scheme: "umbra-mixer-v1",
  });
}
