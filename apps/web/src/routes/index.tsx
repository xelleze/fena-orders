import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { getApiErrorPayload } from "../api/error-utils";
import { healthOptions } from "../api/health";

export const Route = createFileRoute("/")({
    head: () => ({
        meta: [{ title: "Orders" }],
    }),
    component: HomeRoute,
});

function HomeRoute() {
    const { data, error, isPending } = useQuery(healthOptions());

    let status = "checking…";
    if (data) status = data.status;
    else if (error) status = getApiErrorPayload(error)?.message ?? "unreachable";

    return (
        <main className="grid min-h-dvh place-items-center">
            <section className="flex flex-col items-center gap-2">
                <h1 className="text-xl tracking-tight">Orders</h1>
                <p aria-busy={isPending} className="text-muted-foreground">
                    API: {status}
                </p>
            </section>
        </main>
    );
}
