import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

const alertVariants = cva(
    "flex flex-col gap-1 rounded-tile px-4 py-3 text-meta ring-1 ring-inset",
    {
        variants: {
            tone: {
                neutral: "bg-zinc-50 text-zinc-700 ring-zinc-200",
                info: "bg-sky-50 text-sky-900 ring-sky-200",
                success: "bg-emerald-50 text-emerald-900 ring-emerald-200",
                warning: "bg-amber-50 text-amber-900 ring-amber-200",
                danger: "bg-red-50 text-red-800 ring-red-200",
            },
        },
        defaultVariants: { tone: "neutral" },
    },
);

export function Alert({
    tone,
    title,
    children,
    className,
    action,
    live = "polite",
}: VariantProps<typeof alertVariants> & {
    title?: React.ReactNode;
    children?: React.ReactNode;
    className?: string;
    action?: React.ReactNode;
    live?: "polite" | "assertive" | "off";
}) {
    return (
        <div
            role={tone === "danger" ? "alert" : "status"}
            aria-live={live}
            className={cn(alertVariants({ tone }), className)}
        >
            {title && <p className="font-semibold">{title}</p>}
            {children && <div className="text-pretty">{children}</div>}
            {action && <div className="mt-2 flex flex-wrap gap-2">{action}</div>}
        </div>
    );
}
