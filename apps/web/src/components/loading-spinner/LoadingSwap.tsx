import type { ReactNode } from "react";
import { cn } from "../utils";
import { LoadingSpinner } from "./LoadingSpinner";

type LoadingSwapProps = {
    loading: boolean;
    children: ReactNode;
    class?: string;
    loadingLabel?: string;
    spinnerSize?: number | string;
};

const swapTransition =
    "transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]";
const swapVisible = "scale-100 opacity-100 blur-[0px]";
const swapHidden = "scale-[0.25] opacity-0 blur-[4px]";

export function LoadingSwap(props: LoadingSwapProps) {
    return (
        <span className={cn("inline-grid place-items-center", props.class)}>
            <span
                className={cn(
                    "stack-layer",
                    swapTransition,
                    props.loading ? swapHidden : swapVisible,
                )}
            >
                {props.children}
            </span>
            {/* Always mounted so the spinner can cross-fade out as well as in. */}
            <span
                aria-hidden={!props.loading}
                className={cn(
                    "stack-layer",
                    swapTransition,
                    props.loading
                        ? swapVisible
                        : [
                              swapHidden,
                              "[&_.loading-spinner-segment]:[animation-play-state:paused]",
                          ],
                )}
            >
                <LoadingSpinner
                    size={props.spinnerSize ?? 16}
                    label={props.loadingLabel ?? "Loading"}
                />
            </span>
        </span>
    );
}
