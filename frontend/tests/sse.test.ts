import assert from "node:assert/strict";
import test from "node:test";
import { readConsultationResponse, readJsonEventStream, readResponseError, StreamProtocolError } from "../src/api/sse.ts";

function streamFrom(chunks: string[], failure?: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (failure) controller.error(failure);
      else controller.close();
    },
  });
}

test("reads a complete consultation with fragmented UTF-8 and SSE lines", async () => {
  const events: unknown[] = [];
  const payload = `data: {"type":"phase","phase":"routing","status":"completed","data":{"primary_dimension":"career"}}\r\n\r\ndata: {"type":"roles","data":[{"key":"risk"}]}\r\n\r\ndata: {"type":"report","data":{"final_decision":"DEFER"}}\n\ndata: {"type":"done"}\n\n`;
  const encoded = new TextEncoder().encode(payload);
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoded.slice(0, 11));
      controller.enqueue(encoded.slice(11, 67));
      controller.enqueue(encoded.slice(67));
      controller.close();
    },
  }), { status: 200 });
  let succeeded = false;
  await readConsultationResponse(response, event => events.push(event)).then(() => { succeeded = true; });
  assert.equal(succeeded, true);
  assert.deepEqual(events.map((event: any) => event.type), ["phase", "roles", "report", "done"]);
  assert.equal((events[0] as any).data.primary_dimension, "career");
});

test("extracts JSON and plain-text 4xx/5xx errors", async () => {
  assert.equal(await readResponseError(new Response(JSON.stringify({ detail: "Sign in again" }), { status: 401 })), "Sign in again");
  assert.equal(await readResponseError(new Response("Upstream unavailable", { status: 502 })), "Upstream unavailable");
  assert.match(await readResponseError(new Response("", { status: 500 })), /500/);
});

test("rejects HTTP failures before dispatching events or declaring success", async () => {
  for (const status of [401, 503]) {
    const events: unknown[] = [];
    let succeeded = false;
    const completion = readConsultationResponse(
      new Response(JSON.stringify({ detail: `backend ${status}` }), { status }),
      event => events.push(event),
    ).then(() => { succeeded = true; });
    await assert.rejects(
      completion,
      new RegExp(`backend ${status}`),
    );
    assert.equal(events.length, 0);
    assert.equal(succeeded, false);
  }
});

test("rejects an empty response and a stream that ends before done", async () => {
  await assert.rejects(readJsonEventStream(streamFrom([]), () => {}), StreamProtocolError);
  await assert.rejects(readJsonEventStream(streamFrom(['data: {"type":"report","data":{}}\n\n']), () => {}), /before the consultation was complete/);
  await assert.rejects(readConsultationResponse(new Response(null, { status: 200 }), () => {}), /empty consultation stream/);
});

test("rejects malformed and incomplete SSE event payloads", async () => {
  await assert.rejects(readJsonEventStream(streamFrom(["data: {not-json}\n\n"]), () => {}), /invalid event/);
  await assert.rejects(readJsonEventStream(streamFrom(['data: {"type":"report"']), () => {}), /invalid event/);
});

test("surfaces backend error events and cancels incomplete reads", async () => {
  await assert.rejects(readJsonEventStream(streamFrom(['data: {"type":"error","message":"Model unavailable"}\n\n']), () => {}), /Model unavailable/);
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
  });
  const controller = new AbortController();
  const reading = readJsonEventStream(body, () => {}, controller.signal);
  controller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(cancelled, true);
});

test("reports a transport interruption rather than completing successfully", async () => {
  const broken = streamFrom(['data: {"type":"roles","data":[]}\n\n'], new Error("socket reset"));
  await assert.rejects(readJsonEventStream(broken, () => {}), /socket reset/);
});
