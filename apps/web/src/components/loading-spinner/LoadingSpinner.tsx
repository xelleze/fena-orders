import { cn } from "../utils";
import { useMemo, type CSSProperties } from "react";
import "./loading-spinner.css";

type LoadingSpinnerProps = {
    class?: string;
    className?: string;
    size?: number | string;
    label?: string;
};

const SPINNER_BARS = Array.from({ length: 12 }, (_, index) => index);
const SPINNER_DURATION_SECONDS = 0.96;
const SPINNER_STEP_SECONDS = SPINNER_DURATION_SECONDS / SPINNER_BARS.length;
const SPINNER_SEGMENTS = SPINNER_BARS.map((index) => ({
    key: `segment-${index}`,
    style: {
        "--loading-spinner-segment-angle": `${index * 30}deg`,
        "--loading-spinner-segment-delay": `${-(SPINNER_DURATION_SECONDS - index * SPINNER_STEP_SECONDS)}s`,
    } as CSSProperties,
}));

export function LoadingSpinner(props: LoadingSpinnerProps) {
    const size = typeof props.size === "number" ? `${props.size}px` : (props.size ?? "20px");
    const style = useMemo(() => ({ "--loading-spinner-size": size }) as CSSProperties, [size]);

    return (
        <div
            className={cn("loading-spinner-root", props.class, props.className)}
            style={style}
            role="status"
            aria-label={props.label ?? "Loading"}
        >
            <div className="loading-spinner-track" aria-hidden="true">
                {SPINNER_SEGMENTS.map((segment) => (
                    <div
                        key={segment.key}
                        className="loading-spinner-segment"
                        style={segment.style}
                    />
                ))}
            </div>
        </div>
    );
}
