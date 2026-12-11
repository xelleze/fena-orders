import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import TanStackQueryProvider from "../providers/tanstack-query-provider";
import { Toaster } from "@/components/toast";

type RouterContext = {
    queryClient: QueryClient;
};

export const Route = createRootRouteWithContext<RouterContext>()({
    shellComponent: RootComponent,
});

function RootComponent() {
    return (
        <>
            <TanStackQueryProvider>
                <HeadContent />
                <Outlet />
                <Toaster />
                {/* <TanStackRouterDevtools /> */}
                {/* <ReactQueryDevtools /> */}
            </TanStackQueryProvider>
            <Scripts />
        </>
    );
}
