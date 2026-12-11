import { LoadingSpinner } from "./loading-spinner/LoadingSpinner";
import { cn } from "./utils";

export function StateMessage({
    title,
    description,
    action,
    className,
}: {
    title: React.ReactNode;
    description?: React.ReactNode;
    action?: React.ReactNode;
    className?: string;
}) {
    return (
        <div
            className={cn(
                "flex flex-col items-center gap-2 rounded-card border border-dashed border-zinc-300 px-6 py-12 text-center",
                className,
            )}
        >
            <p className="text-title font-semibold text-zinc-900">{title}</p>
            {description && <p className="max-w-md text-meta text-zinc-500">{description}</p>}
            {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
        </div>
    );
}

export function LoadingState({ label, className }: { label: string; className?: string }) {
    return (
        <div
            className={cn(
                "flex items-center justify-center gap-3 py-16 text-meta text-zinc-500",
                className,
            )}
        >
            <LoadingSpinner size={18} label={label} />
            <span aria-hidden="true">{label}</span>
        </div>
    );
}
