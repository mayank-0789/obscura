import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { getAttestationPublicKey } from "@/lib/attestation";

// Public: merchants fetch this attestation public key for the merchant SDK.
// Derived from the secret so it matches what x402/sign signs with. No auth — it's public.
export function GET() {
  return apiOk({
    publicKey: getAttestationPublicKey(env.OBSCURA_ATTESTATION_SECRET),
    scheme: "umbra-mixer-v1",
  });
}
