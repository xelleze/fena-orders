type ChevronDownIconProps = React.SVGProps<SVGSVGElement>;

export function ChevronUpIcon(props: ChevronDownIconProps) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            className="size-6"
            {...props}
        >
            <title>Chevron up</title>
            <path d="m18 15-6-6-6 6" />
        </svg>
    );
}
