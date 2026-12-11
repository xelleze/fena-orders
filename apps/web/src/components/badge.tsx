import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

const badgeVariants = cva(
    "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium whitespace-nowrap ring-1 ring-inset",
    {
        variants: {
            tone: {
                neutral: "bg-zinc-100 text-zinc-700 ring-zinc-200",
                success: "bg-emerald-50 text-emerald-800 ring-emerald-200",
                warning: "bg-amber-50 text-amber-800 ring-amber-200",
                danger: "bg-red-50 text-red-700 ring-red-200",
                info: "bg-sky-50 text-sky-800 ring-sky-200",
                progress: "bg-violet-50 text-violet-800 ring-violet-200",
            },
        },
        defaultVariants: { tone: "neutral" },
    },
);

const dotVariants = cva("size-1.5 rounded-full", {
    variants: {
        tone: {
            neutral: "bg-zinc-400",
            success: "bg-emerald-500",
            warning: "bg-amber-500",
            danger: "bg-red-500",
            info: "bg-sky-500",
            progress: "bg-violet-500 motion-safe:animate-pulse",
        },
    },
    defaultVariants: { tone: "neutral" },
});

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;

export function Badge({
    tone,
    dot = true,
    className,
    children,
    ...props
}: React.ComponentProps<"span"> & { tone?: BadgeTone; dot?: boolean }) {
    return (
        <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props}>
            {dot && <span aria-hidden="true" className={dotVariants({ tone })} />}
            {children}
        </span>
    );
}
