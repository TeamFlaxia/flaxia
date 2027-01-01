// Binary frame extraction for Wisp WebSocket messages.
//
// The Workers runtime delivers server-side binary WebSocket messages as Blob
// by default (WHATWG `binaryType = 'blob'`). Depending on the runtime and the
// client, the frame can also arrive as an ArrayBuffer, a Uint8Array or another
// ArrayBufferView (e.g. Node Buffer). Normalize every binary representation
// here so Wisp CONNECT/DATA frames are never silently dropped.

/**
 * Return the raw bytes of a binary WebSocket message, or null for text and
 * other non-binary payloads (Wisp frames are always binary). Blob conversion
 * is asynchronous; callers must preserve arrival order by awaiting inside a
 * serialized chain.
 */
export async function socketMessageBytes(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  return null;
}
