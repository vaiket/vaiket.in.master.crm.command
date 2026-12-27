import { NextResponse } from "next/server";

export type BodyResult<T> = { data: T; error: null } | { data: null; error: NextResponse };
const tooLarge = () => NextResponse.json({ error: "Request body too large." }, { status: 413 });
const invalid = () => NextResponse.json({ error: "Invalid request body." }, { status: 400 });

async function readBytes(request: Request, limit: number): Promise<BodyResult<Uint8Array<ArrayBuffer>>> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > limit) return { data: null, error: tooLarge() };
  if (!request.body) return { data: new Uint8Array(0), error: null };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return { data: null, error: tooLarge() };
      }
      chunks.push(value);
    }
  } catch { return { data: null, error: invalid() }; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return { data: bytes, error: null };
}

export async function readTextBody(request: Request, limit = 65_536): Promise<BodyResult<string>> {
  const result = await readBytes(request, limit);
  if (result.error) return result;
  return { data: new TextDecoder().decode(result.data), error: null };
}

export async function readJsonBody(request: Request, limit = 65_536): Promise<BodyResult<unknown>> {
  const result = await readTextBody(request, limit);
  if (result.error) return result;
  try { return { data: JSON.parse(result.data), error: null }; }
  catch { return { data: null, error: invalid() }; }
}

export async function readFormBody(request: Request, limit = 65_536): Promise<BodyResult<FormData>> {
  const result = await readBytes(request, limit);
  if (result.error) return result;
  try {
    const bounded = new Request(request.url, { method: "POST", headers: { "content-type": request.headers.get("content-type") ?? "" }, body: result.data });
    return { data: await bounded.formData(), error: null };
  } catch { return { data: null, error: invalid() }; }
}
