import type { QueryClient } from "@tanstack/react-query";
import {
    createRootRouteWithContext,
    HeadContent,
    Link,
    Outlet,
    Scripts,
} from "@tanstack/react-router";
import TanStackQueryProvider from "../providers/tanstack-query-provider";
import { Toaster } from "@/components/toast";
import { StateMessage } from "@/components/state-message";
import { buttonVariants } from "@/components/button";
import { CartProvider } from "@/lib/cart";

type RouterContext = {
    queryClient: QueryClient;
};

export const Route = createRootRouteWithContext<RouterContext>()({
    shellComponent: RootComponent,
    notFoundComponent: NotFound,
});

function RootComponent() {
    return (
        <>
            <TanStackQueryProvider>
                <CartProvider>
                    <HeadContent />
                    <a
                        href="#main"
                        className="sr-only z-50 rounded-lg bg-white px-3 py-2 shadow-floating focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
                    >
                        Skip to content
                    </a>
                    <Outlet />
                    <Toaster />
                </CartProvider>
            </TanStackQueryProvider>
            <Scripts />
        </>
    );
}

function NotFound() {
    return (
        <main id="main" className="mx-auto max-w-xl px-4 py-24">
            <StateMessage
                title="Page not found"
                description="The page you were looking for doesn't exist."
                action={
                    <Link to="/" className={buttonVariants({ variant: "outline" })}>
                        Go to the shop
                    </Link>
                }
            />
        </main>
    );
}
