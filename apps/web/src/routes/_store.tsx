import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { BrandMark } from "@/components/brand";
import { buttonVariants } from "@/components/button";
import { cn } from "@/components/utils";
import { useCart } from "@/lib/cart";

export const Route = createFileRoute("/_store")({
    component: StoreLayout,
});

function StoreLayout() {
    const cart = useCart();

    return (
        <div className="flex min-h-dvh flex-col bg-canvas text-sm">
            <header className="sticky top-0 z-40 border-b border-zinc-200/80 bg-white/90 backdrop-blur">
                <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6">
                    <Link
                        to="/"
                        className="nav-focus-ring rounded-md"
                        aria-label="Fena Orders shop"
                    >
                        <BrandMark />
                    </Link>
                    <nav aria-label="Main" className="ml-auto flex items-center gap-1">
                        <Link
                            to="/manage/orders"
                            className={cn(buttonVariants({ variant: "ghost" }), "text-zinc-600")}
                        >
                            <span className="hidden sm:inline">Order management</span>
                            <span className="sm:hidden">Manage</span>
                        </Link>
                        <Link
                            to="/cart"
                            className={buttonVariants({ variant: "outline" })}
                            aria-label={`Cart, ${cart.itemCount} ${cart.itemCount === 1 ? "item" : "items"}`}
                        >
                            Cart
                            <span
                                aria-hidden="true"
                                className="grid h-5 min-w-5 place-items-center rounded-full bg-zinc-950 px-1.5 text-xs font-semibold text-white tabular-nums"
                            >
                                {cart.itemCount}
                            </span>
                        </Link>
                    </nav>
                </div>
            </header>
            <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
                <Outlet />
            </main>
            <footer className="border-t border-zinc-200/80 py-6 text-center text-meta text-zinc-500">
                Local demonstration with synthetic data. Payments, emails and refunds are simulated.
            </footer>
        </div>
    );
}
