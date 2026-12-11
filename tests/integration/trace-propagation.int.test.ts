import { randomUUID } from "node:crypto";
import { createDatabase, type Database } from "@orders/db";
import { inTransaction } from "@orders/db/transaction";
import { Result } from "@orders/errors";
import { createQueueClient, enqueue, type QueueClient, type QueueDefinition } from "@orders/queue";
import { createLogger, registerTracing } from "@orders/telemetry";
import { startWorker, type JobHandler, type Worker } from "@orders/worker";
import {
    context,
    createTraceState,
    propagation,
    ROOT_CONTEXT,
    type SpanContext,
    SpanKind,
    trace,
    TraceFlags,
} from "@opentelemetry/api";
import { InMemorySpanExporter, type NodeTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedQueue, deleteQueues, samplePayload } from "../support/queues";
import { TEST_DATABASE_URL } from "../support/test-database";
import { waitFor } from "../support/wait";

type IsolatedQueue = Awaited<ReturnType<typeof createIsolatedQueue>>;
type Observed = { spanContext: SpanContext | undefined; baggageKeys: string[] };

const UPSTREAM: SpanContext = {
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    spanId: "00f067aa0ba902b7",
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
    traceState: createTraceState("vendor=value"),
};
const BAGGAGE_SECRET = "jane.doe@example.com";

function observingHandler(queue: IsolatedQueue, observed: Observed[]): JobHandler {
    const handler: JobHandler<IsolatedQueue> = {
        queue,
        handle() {
            const baggage = propagation.getActiveBaggage();
            observed.push({
                spanContext: trace.getActiveSpan()?.spanContext(),
                baggageKeys: baggage ? baggage.getAllEntries().map(([key]) => key) : [],
            });
            return Promise.resolve(null);
        },
    };
    return handler as JobHandler;
}

describe("trace propagation through the queue", () => {
    let provider: NodeTracerProvider;
    const exporter = new InMemorySpanExporter();
    let database: Database;
    let producer: QueueClient;
    const queues: QueueDefinition[] = [];
    const workers: Worker[] = [];

    beforeAll(async () => {
        provider = registerTracing({
            serviceName: "orders-test",
            spanProcessors: [new SimpleSpanProcessor(exporter)],
        });
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 2,
            applicationName: "orders-test-app",
        });
        producer = createQueueClient({
            connectionString: TEST_DATABASE_URL,
            applicationName: "orders-test-producer",
            maxConnections: 2,
            role: "producer",
        });
        await producer.start();
    });

    afterEach(async () => {
        await Promise.all(workers.splice(0).map((worker) => worker.stop()));
        await deleteQueues(producer, queues);
        exporter.reset();
    });

    afterAll(async () => {
        await producer.stop({ graceful: false });
        await database.close();
        await provider.shutdown();
        trace.disable();
        propagation.disable();
        context.disable();
    });

    async function launchWorker(handler: JobHandler) {
        const worker = await startWorker({
            connectionString: TEST_DATABASE_URL,
            applicationName: `orders-test-worker-${randomUUID()}`,
            databasePoolMax: 2,
            queuePoolMax: 2,
            handlers: [handler],
            logger: createLogger({ service: "orders-test-worker", level: "silent" }),
            pollingIntervalSeconds: 0.5,
            shutdownTimeoutMs: 5_000,
        });
        workers.push(worker);
        return worker;
    }

    function enqueueWithinRequest(queue: IsolatedQueue) {
        const upstream = trace.setSpanContext(ROOT_CONTEXT, UPSTREAM);
        const withBaggage = propagation.setBaggage(
            upstream,
            propagation.createBaggage({ "customer.email": { value: BAGGAGE_SECRET } }),
        );

        return context.with(withBaggage, () =>
            trace.getTracer("orders-test").startActiveSpan("POST /orders", async (requestSpan) => {
                const result = await inTransaction(database.db, async (tx) =>
                    Result.ok(await enqueue(producer, tx, queue, samplePayload())),
                );
                requestSpan.end();
                if (!result.ok) throw result.error;
                return result.value;
            }),
        );
    }

    async function storedJob(jobId: string) {
        const { rows } = await database.pool.query<{ data: unknown; trace_context: Record<string, string> | null }>(
            "SELECT data, trace_context FROM pgboss.job WHERE id = $1",
            [jobId],
        );
        return rows[0];
    }

    it("stores W3C trace context with a transactionally enqueued job", async () => {
        const queue = await createIsolatedQueue(producer);
        queues.push(queue);

        const jobId = await enqueueWithinRequest(queue);
        const stored = await storedJob(jobId);

        expect(Object.keys(stored?.trace_context ?? {}).toSorted()).toEqual(["traceparent", "tracestate"]);
        expect(stored?.trace_context?.traceparent).toMatch(new RegExp(`^00-${UPSTREAM.traceId}-[0-9a-f]{16}-01$`, "u"));
        expect(stored?.trace_context?.tracestate).toBe("vendor=value");
    });

    it("does not persist W3C Baggage on the job", async () => {
        const queue = await createIsolatedQueue(producer);
        queues.push(queue);

        const jobId = await enqueueWithinRequest(queue);
        const stored = await storedJob(jobId);

        expect(stored?.trace_context).not.toHaveProperty("baggage");
        expect(JSON.stringify(stored)).not.toContain(BAGGAGE_SECRET);
        expect(JSON.stringify(stored)).not.toContain("customer.email");
    });

    it("continues the producer's trace when the worker consumes the job", async () => {
        const queue = await createIsolatedQueue(producer);
        queues.push(queue);
        const observed: Observed[] = [];
        await launchWorker(observingHandler(queue, observed));

        const jobId = await enqueueWithinRequest(queue);
        await waitFor(() => observed.length === 1, { description: "the job to be handled" });

        const [handled] = observed;
        expect(handled?.spanContext?.traceId).toBe(UPSTREAM.traceId);
        expect(handled?.spanContext?.traceState?.get("vendor")).toBe("value");
        expect(handled?.baggageKeys).toEqual([]);

        const spans = await waitFor(
            () => {
                const finished = exporter.getFinishedSpans();
                const send = finished.find(
                    (span) => span.kind === SpanKind.PRODUCER && span.attributes["messaging.message.id"] === jobId,
                );
                const process = finished.find(
                    (span) => span.kind === SpanKind.CONSUMER && span.attributes["messaging.message.id"] === jobId,
                );
                return send && process && { send, process };
            },
            { description: "the send and process spans to finish" },
        );
        expect(spans.send.spanContext().traceId).toBe(UPSTREAM.traceId);
        expect(spans.process.spanContext().traceId).toBe(UPSTREAM.traceId);
        expect(spans.process.parentSpanContext?.spanId).toBe(spans.send.spanContext().spanId);
    });
});
