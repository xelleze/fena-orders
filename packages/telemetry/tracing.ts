import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeTracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export function registerTracing(options: { serviceName: string; spanProcessors: SpanProcessor[] }) {
    const provider = new NodeTracerProvider({
        resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: options.serviceName }),
        spanProcessors: options.spanProcessors,
    });
    provider.register();
    return provider;
}
