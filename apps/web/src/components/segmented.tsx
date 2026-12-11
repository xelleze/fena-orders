import { cn } from "./utils";

export const segmentedGroupClass = "inline-flex rounded-lg bg-zinc-200/60 p-0.5";

export const segmentClass = (active: boolean) =>
    cn(
        "nav-focus-ring inline-flex h-7 items-center rounded-md px-3 text-meta font-medium whitespace-nowrap transition-colors",
        active ? "bg-white text-zinc-950 shadow-card" : "text-zinc-600 hover:text-zinc-950",
    );

export function SegmentedButtons<T extends string>({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: T;
    options: readonly { value: T; label: string }[];
    onChange: (value: T) => void;
}) {
    return (
        <div role="group" aria-label={label} className={segmentedGroupClass}>
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    aria-pressed={option.value === value}
                    className={segmentClass(option.value === value)}
                    onClick={() => onChange(option.value)}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}
