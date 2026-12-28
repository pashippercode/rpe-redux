/**
 * Regression coverage for concurrent temporal analysis worker reads (anonymous
 * concurrency, requestId supersede namespace isolation, and index cache
 * recovery on ensureIndex failure, worker error, and dispose).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart } from "../../core/global/chart/chart.ts";
import { connectChartApi } from "../../core/edit/chart/api.ts";
import { createTemporalAnalysisHost } from "../../frontend/screens/editor/workspace/runtime/bindings/temporalAnalysisBindings.ts";

class StubWorker {
  static instances = [];
  onmessage = null;
  onerror = null;
  posted = [];
  terminated = false;
  onPost = null;

  constructor() {
    StubWorker.instances.push(this);
  }

  postMessage(message) {
    this.posted.push(message);
    if (this.onPost) {
      this.onPost(message, this);
    }
  }

  emitMessage(data) {
    this.onmessage?.({ data });
  }

  emitError(message) {
    this.onerror?.({ message });
  }

  terminate() {
    this.terminated = true;
  }
}

function withStubWorker(run) {
  const previous = globalThis.Worker;
  StubWorker.instances = [];
  globalThis.Worker = StubWorker;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.Worker = previous;
      StubWorker.instances = [];
    });
}

test("temporalAnalysisHost runs concurrent anonymous reads without mutual cancellation and isolates namespaces", async () => {
  await withStubWorker(async () => {
    const chart = createChart();
    const disconnect = connectChartApi({
      chart: () => chart,
      revision: () => ({ chartFingerprint: "fp-1", generation: 1 }),
    });
    const host = createTemporalAnalysisHost({
      preview: { chart },
      timeline: { getSession: () => ({ chart }) },
    });
    const worker = StubWorker.instances[0];
    try {
      const heldReads = [];
      worker.onPost = (message) => {
        if (message.kind === "set-chart") {
          queueMicrotask(() => worker.emitMessage({ kind: "ready", id: message.id }));
          return;
        }
        heldReads.push(message);
      };

      // Concurrent reads without requestId (and empty/blank tokens) must all survive.
      const p1 = host.readPage("metadata");
      const p2 = host.readPage("lines", { projection: "summary" });
      const p3 = host.readPage("notes", { requestId: "   " });
      const p4 = host.readPage("events", { requestId: "" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(heldReads.length, 4);
      for (const req of heldReads) {
        worker.emitMessage({
          kind: "read-page",
          id: req.id,
          items: [req.collection],
          total: 1,
          revision: req.revision,
        });
      }
      const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
      assert.deepEqual(r1.items, ["metadata"]);
      assert.deepEqual(r2.items, ["lines"]);
      assert.deepEqual(r3.items, ["notes"]);
      assert.deepEqual(r4.items, ["events"]);

      // Same explicit requestId across read/read-page supersedes only the earlier read,
      // while query-at with the same requestId lives in a separate namespace.
      heldReads.length = 0;
      const readOld = host.read("notes", { requestId: "shared-token" });
      const readOldRejection = assert.rejects(readOld, (error) => error?.code === "stale_read");
      const querySameToken = host.queryAt({
        beat: 0,
        surface: "preview",
        requestId: "shared-token",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const readNew = host.readPage("notes", { requestId: "shared-token" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      await readOldRejection;

      const queryReq = heldReads.find((msg) => msg.kind === "query-at");
      const newReadReq = heldReads.find((msg) => msg.kind === "read-page");
      assert.ok(queryReq && newReadReq);

      worker.emitMessage({
        kind: "query-at",
        id: queryReq.id,
        revision: queryReq.revision,
        result: {
          totalHits: 0,
          truncated: false,
          ordering: "lineIndex,notes,judgeLine,eventTrack,eventIndex",
          hits: [],
        },
      });
      worker.emitMessage({
        kind: "read-page",
        id: newReadReq.id,
        revision: newReadReq.revision,
        items: ["fresh"],
        total: 1,
      });

      const [queryRes, readRes] = await Promise.all([querySameToken, readNew]);
      assert.equal(queryRes.totalHits, 0);
      assert.deepEqual(readRes.items, ["fresh"]);
    } finally {
      host.dispose();
      disconnect();
    }
  });
});

test("temporalAnalysisHost clears cached index on ensureIndex failure, worker error, and dispose", async () => {
  await withStubWorker(async () => {
    const chart = createChart();
    const disconnect = connectChartApi({
      chart: () => chart,
      revision: () => ({ chartFingerprint: "fp-err", generation: 1 }),
    });
    const host = createTemporalAnalysisHost({
      preview: { chart },
      timeline: { getSession: () => ({ chart }) },
    });
    const worker = StubWorker.instances[0];
    try {
      let setChartAttempts = 0;
      worker.onPost = (message) => {
        if (message.kind === "set-chart") {
          setChartAttempts += 1;
          if (setChartAttempts === 1) {
            throw new Error("sync clone boom");
          }
          if (setChartAttempts === 2) {
            queueMicrotask(() =>
              worker.emitMessage({ kind: "error", id: message.id, message: "index boom" }),
            );
            return;
          }
          queueMicrotask(() => worker.emitMessage({ kind: "ready", id: message.id }));
          return;
        }
        queueMicrotask(() =>
          worker.emitMessage({
            kind: "read-page",
            id: message.id,
            items: ["recovered"],
            total: 1,
            revision: message.revision,
          }),
        );
      };

      await assert.rejects(host.readPage("metadata"), /sync clone boom/);
      await assert.rejects(host.readPage("metadata"), /index boom/);
      // Next call must rebuild the index rather than reusing a rejected promise.
      const recovered = await host.readPage("metadata");
      assert.deepEqual(recovered.items, ["recovered"]);
      assert.equal(setChartAttempts, 3);

      // worker.onerror clears cached index so the subsequent request sends set-chart again.
      worker.emitError("worker crashed");
      const afterError = await host.readPage("metadata");
      assert.deepEqual(afterError.items, ["recovered"]);
      assert.equal(setChartAttempts, 4);

      // After dispose, subsequent calls reject immediately with stale_read instead of hanging.
      host.dispose();
      await assert.rejects(host.readPage("metadata"), (error) => error?.code === "stale_read");
    } finally {
      disconnect();
    }
  });
});
