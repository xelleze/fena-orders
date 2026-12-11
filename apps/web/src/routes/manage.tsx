import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { BrandMark } from "@/components/brand";

export const Route = createFileRoute("/manage")({
    component: ManageLayout,
});

const navLinkClass =
    "nav-focus-ring flex h-8 items-center rounded-md px-2.5 text-zinc-400 transition-colors hover:bg-white/5 hover:text-white data-[status=active]:bg-white/10 data-[status=active]:text-white";

function ManageLayout() {
    return (
        <div className="min-h-dvh bg-canvas lg:grid lg:grid-cols-[14rem_1fr]">
            <div className="bg-zinc-950">
                <aside className="text-zinc-300 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
                    <div className="flex h-14 items-center gap-3 px-4 lg:h-auto lg:flex-col lg:items-start lg:gap-1 lg:px-5 lg:pt-6 lg:pb-5">
                        <Link to="/manage/orders" className="nav-focus-ring rounded-md text-white">
                            <BrandMark inverted />
                        </Link>
                        <span className="text-caption font-medium tracking-wide text-zinc-500 uppercase max-lg:hidden">
                            Order management
                        </span>
                        <nav
                            aria-label="Management"
                            className="ml-auto flex items-center gap-1 lg:mt-6 lg:ml-0 lg:w-full lg:flex-col lg:items-stretch"
                        >
                            <Link to="/manage/orders" className={navLinkClass}>
                                Orders
                            </Link>
                            <Link to="/" className={navLinkClass}>
                                <span className="lg:hidden">Shop</span>
                                <span className="max-lg:hidden">← Back to the shop</span>
                            </Link>
                        </nav>
                    </div>
                    <p className="mx-5 mt-auto mb-5 rounded-tile bg-white/5 p-3 text-meta text-zinc-400 max-lg:hidden">
                        Local demonstration. This area is not access-controlled; production would
                        need authentication.
                    </p>
                </aside>
            </div>
            <main id="main" className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
                <Outlet />
            </main>
        </div>
    );
}
