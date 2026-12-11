type ChevronDownIconProps = React.SVGProps<SVGSVGElement>;

export function ChevronDownIcon(props: ChevronDownIconProps) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            className="size-6"
            aria-label="chevron"
            {...props}
        >
            <title>Chevron down</title>
            <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
        </svg>
    );
}
