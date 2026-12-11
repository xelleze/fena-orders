type CheckIconProps = React.SVGProps<SVGSVGElement>;

export function CheckIcon(props: CheckIconProps) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            stroke="currentColor"
            className="size-6"
            {...props}
        >
            <title>Check</title>
            <path d="M20 6 9 17l-5-5" />
        </svg>
    );
}
