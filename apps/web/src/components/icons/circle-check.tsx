type CircleCheckIconProps = React.SVGProps<SVGSVGElement>;

export function CircleCheckIcon(props: CircleCheckIconProps) {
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
            <title>Success</title>
            <circle cx="12" cy="12" r="10" />
            <path d="m9 12 2 2 4-4" />
        </svg>
    );
}
