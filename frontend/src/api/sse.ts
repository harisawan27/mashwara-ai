export interface StreamEvent {
  type?: string;
  [key: string]: unknown;
}

export class StreamProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamProtocolError";
  }
}

/** Validate the HTTP response, then consume its consultation events to a terminal done event. */
export async function readConsultationResponse(
  response: Response,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.ok) throw new Error(await readResponseError(response));
  if (!response.body) throw new StreamProtocolError("The server returned an empty consultation stream. Please try again.");
  await readJsonEventStream(response.body, onEvent, signal);
}

/** Read JSON SSE messages, preserving event boundaries across arbitrary network chunks. */
export async function readJsonEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];
  let sawDone = false;
  let shouldCancel = false;
  const cancelOnAbort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });

  const dispatch = () => {
    if (!dataLines.length) return;
    const data = dataLines.join("\n");
    dataLines = [];
    let event: StreamEvent;
    try {
      event = JSON.parse(data) as StreamEvent;
    } catch {
      throw new StreamProtocolError("The consultation stream contained an invalid event.");
    }
    if (!event || typeof event !== "object" || Array.isArray(event) || typeof event.type !== "string") {
      throw new StreamProtocolError("The consultation stream contained an unsupported event.");
    }
    onEvent(event);
    if (event.type === "error") {
      const message = typeof event.message === "string" && event.message.trim()
        ? event.message.trim()
        : "The consultation could not be completed.";
      throw new Error(message);
    }
    if (event.type === "done") sawDone = true;
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":") || line.startsWith("event:") || line.startsWith("id:") || line.startsWith("retry:")) return;
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
      return;
    }
    // Ignore SSE extension fields, but reject non-SSE payload text rather than
    // silently declaring a malformed response successful.
    if (/^[\w-]+:/.test(line)) return;
    throw new StreamProtocolError("The consultation stream was interrupted by an invalid event.");
  };

  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("The consultation was cancelled.", "AbortError");
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) processLine(line);
    }

    buffer += decoder.decode();
    if (buffer) processLine(buffer);
    dispatch();
    if (signal?.aborted) throw new DOMException("The consultation was cancelled.", "AbortError");
    if (!sawDone) throw new StreamProtocolError("The connection ended before the consultation was complete. Please try again.");
  } catch (error) {
    shouldCancel = !sawDone;
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    if (shouldCancel) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readResponseError(response: Response): Promise<string> {
  const raw = await response.text().catch(() => "");
  if (raw) {
    try {
      const body = JSON.parse(raw) as { detail?: unknown; error?: unknown; message?: unknown };
      for (const value of [body.detail, body.error, body.message]) {
        if (typeof value === "string" && value.trim()) return value.trim();
        if (Array.isArray(value)) {
          const message = value.map(item => typeof item?.msg === "string" ? item.msg : "").filter(Boolean).join("; ");
          if (message) return message;
        }
      }
    } catch {
      // A proxy may return plain text or HTML; keep useful short text only.
    }
    const plain = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (plain && !/^(<!doctype|<html)/i.test(plain)) return plain.slice(0, 500);
  }
  return `The consultation request failed (${response.status}). Please try again.`;
}
