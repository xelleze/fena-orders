import { cn } from "./utils";

export function BrandMark({ className, inverted }: { className?: string; inverted?: boolean }) {
    return (
        <span className={cn("flex items-center gap-2 font-semibold tracking-tight", className)}>
            <span
                aria-hidden="true"
                className={cn(
                    "grid size-6 place-items-center rounded-md text-[0.6875rem] font-bold",
                    inverted ? "bg-white text-zinc-950" : "bg-zinc-950 text-white",
                )}
            >
                F
            </span>
            Fena Orders
        </span>
    );
}
