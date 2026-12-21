/** Bound a streamed response body even when Content-Length is absent or dishonest. */
export async function boundedResponseBody(
  response: Response,
  maximum: number,
  makeError: (message: string) => Error,
  label = 'Media',
): Promise<Buffer> {
  if (!response.body || Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel();
    throw makeError(`${label} response is missing or too large`);
  }
  const reader = response.body.getReader(), chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) {
        await reader.cancel();
        throw makeError(`${label} response is too large`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
