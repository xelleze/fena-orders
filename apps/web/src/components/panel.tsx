import { cn } from "./utils";

export function Panel({ className, ...props }: React.ComponentProps<"section">) {
    return (
        <section
            data-slot="panel"
            className={cn("rounded-card bg-white shadow-card", className)}
            {...props}
        />
    );
}

export function PanelHeader({
    title,
    description,
    action,
    className,
    headingLevel = 2,
}: {
    title: React.ReactNode;
    description?: React.ReactNode;
    action?: React.ReactNode;
    className?: string;
    headingLevel?: 2 | 3;
}) {
    const Heading = headingLevel === 2 ? "h2" : "h3";
    return (
        <header className={cn("flex items-start justify-between gap-3 px-5 pt-4", className)}>
            <div className="flex min-w-0 flex-col gap-0.5">
                <Heading className="text-title font-semibold text-zinc-950">{title}</Heading>
                {description && <p className="text-meta text-zinc-500">{description}</p>}
            </div>
            {action}
        </header>
    );
}

export function PanelBody({ className, ...props }: React.ComponentProps<"div">) {
    return <div className={cn("px-5 pt-3 pb-5", className)} {...props} />;
}

export function DescriptionList({ className, ...props }: React.ComponentProps<"dl">) {
    return (
        <dl
            className={cn("grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-meta", className)}
            {...props}
        />
    );
}

export function DescriptionItem({ term, children }: { term: string; children: React.ReactNode }) {
    return (
        <>
            <dt className="text-zinc-500">{term}</dt>
            <dd className="min-w-0 text-right text-zinc-900 tabular-nums">{children}</dd>
        </>
    );
}
