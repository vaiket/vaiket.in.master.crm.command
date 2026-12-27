import { createHmac, timingSafeEqual } from "node:crypto";
import { vobizCredentials } from "./vobiz";

export function validVobizSignature(request: Request) {
  const edgeExpected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const edgeSupplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  if (edgeExpected && edgeSupplied.length === edgeExpected.length && timingSafeEqual(Buffer.from(edgeExpected), Buffer.from(edgeSupplied))) return true;
  const token = vobizCredentials()?.authToken;
  if (!token) return false;
  const signatureV3 = request.headers.get("x-vobiz-signature-v3");
  const nonceV3 = request.headers.get("x-vobiz-signature-v3-nonce");
  const signatureV2 = request.headers.get("x-vobiz-signature-v2");
  const nonceV2 = request.headers.get("x-vobiz-signature-v2-nonce");
  const signature = signatureV3 || signatureV2;
  const nonce = signatureV3 ? nonceV3 : nonceV2;
  if (!signature || !nonce) return false;
  const parsed = new URL(request.url);
  const baseUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  const expected = createHmac("sha256", token).update(signatureV3 ? `${baseUrl}.${nonce}` : `${baseUrl}${nonce}`).digest("base64");
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}
