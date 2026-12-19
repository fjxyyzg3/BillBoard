export type BoundedBodyErrorCode = "TOO_LARGE" | "TIMEOUT" | "INVALID";

export class BoundedBodyError extends Error {
  readonly code: BoundedBodyErrorCode;

  constructor(code: BoundedBodyErrorCode) {
    super(code);
    this.name = "BoundedBodyError";
    this.code = code;
  }
}

export async function readBoundedBody(request: Request, maxBytes: number, signal = request.signal): Promise<Buffer> {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    throw new BoundedBodyError("TOO_LARGE");
  }
  if (!request.body) throw new BoundedBodyError("INVALID");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  let stopping: Promise<void> | undefined;
  const cancel = () => {
    stopping ??= reader.cancel().catch(() => undefined);
    return stopping;
  };
  const onAbort = () => {
    void cancel();
  };
  bounded.addEventListener("abort", onAbort, { once: true });
  let bytes = 0;
  try {
    while (true) {
      if (bounded.aborted) throw new BoundedBodyError("TIMEOUT");
      const { value, done } = await reader.read();
      if (bounded.aborted) throw new BoundedBodyError("TIMEOUT");
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new BoundedBodyError("TOO_LARGE");
      chunks.push(value);
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    bounded.removeEventListener("abort", onAbort);
    await cancel();
    reader.releaseLock();
  }
}
