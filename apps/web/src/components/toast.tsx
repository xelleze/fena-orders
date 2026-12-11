import { Toast as ToastPrimitive } from "@base-ui/react/toast";

import { cn } from "./utils";
import { Button } from "./button";
import { CircleCheckIcon } from "./icons/circle-check";
import { CircleXIcon } from "./icons/circle-x";
import { XIcon } from "./icons/x";
import { LoadingSpinner } from "./loading-spinner/LoadingSpinner";

// Toasts added before <Toaster /> mounts, e.g. from a route loader on a fresh page load, rely on a
// patch to Base UI. See patches/README.md.
export const toast = ToastPrimitive.createToastManager();

function ToastViewport({ className, ...props }: ToastPrimitive.Viewport.Props) {
    return (
        <ToastPrimitive.Viewport
            data-slot="toast-viewport"
            className={cn(
                "pointer-events-none fixed inset-x-4 bottom-(--viewport-bottom) z-50 mx-auto w-auto max-w-sm outline-none [--viewport-bottom:calc(var(--mobile-nav-total-height)+1rem)] sm:right-4 sm:left-auto sm:mx-0 sm:w-full sm:[--viewport-bottom:1rem]",
                className,
            )}
            {...props}
        />
    );
}

// Stacking, expand-on-hover and swipe-to-dismiss, from shadcn's Base UI toast.
function Toast({ className, ...props }: ToastPrimitive.Root.Props) {
    return (
        <ToastPrimitive.Root
            data-slot="toast"
            className={cn(
                "group/toast pointer-events-auto absolute right-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full origin-bottom rounded-xl bg-white text-zinc-900 shadow-lg ring-1 ring-zinc-950/10 will-change-transform outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
                "[--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))] [--offscreen-y:calc(100%+var(--viewport-bottom))]",
                "h-(--height) [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms]",
                "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
                "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
                "data-limited:opacity-0 data-starting-style:[transform:translateY(var(--offscreen-y))]",
                "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(var(--offscreen-y))]",
                "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+var(--offscreen-y)))]",
                "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
                "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
                "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
                "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+var(--offscreen-y)))]",
                "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
                "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
                "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
                className,
            )}
            {...props}
        />
    );
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
    return (
        <ToastPrimitive.Content
            data-slot="toast-content"
            className={cn(
                "flex h-full items-center gap-3 overflow-hidden p-4 transition-opacity duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] data-behind:opacity-0 data-expanded:opacity-100",
                className,
            )}
            {...props}
        />
    );
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
    return (
        <ToastPrimitive.Title
            data-slot="toast-title"
            className={cn("font-medium text-pretty", className)}
            {...props}
        />
    );
}

function ToastDescription({ className, ...props }: ToastPrimitive.Description.Props) {
    return (
        <ToastPrimitive.Description
            data-slot="toast-description"
            className={cn("text-pretty text-zinc-600", className)}
            {...props}
        />
    );
}

const toastCloseButton = <Button hitArea variant="ghost" size="icon-sm" />;

function ToastClose() {
    return (
        <ToastPrimitive.Close
            data-slot="toast-close"
            aria-label="Close toast"
            render={toastCloseButton}
            className="shrink-0 text-zinc-500 hover:text-zinc-900"
        >
            <XIcon aria-hidden="true" className="size-4" />
        </ToastPrimitive.Close>
    );
}

function toastIcon(type: string | undefined) {
    switch (type) {
        case "success":
            return <CircleCheckIcon className="size-4" />;
        case "error":
            return <CircleXIcon className="size-4 text-red-700" />;
        case "loading":
            return <LoadingSpinner size={16} />;
        default:
            return null;
    }
}

function ToastIcon({ type }: { type: string | undefined }) {
    const icon = toastIcon(type);

    if (!icon) {
        return null;
    }

    // The toast announces itself, so the icon (and the spinner's own status role) stays hidden.
    return (
        <span data-slot="toast-icon" aria-hidden="true" className="shrink-0">
            {icon}
        </span>
    );
}

function ToastList() {
    const { toasts } = ToastPrimitive.useToastManager();

    return toasts.map((toastItem) => (
        <Toast key={toastItem.id} toast={toastItem}>
            <ToastContent>
                <ToastIcon type={toastItem.type} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <ToastTitle />
                    <ToastDescription />
                </div>
                <ToastClose />
            </ToastContent>
        </Toast>
    ));
}

export function Toaster() {
    return (
        <ToastPrimitive.Provider toastManager={toast}>
            <ToastPrimitive.Portal data-slot="toast-portal">
                <ToastViewport>
                    <ToastList />
                </ToastViewport>
            </ToastPrimitive.Portal>
        </ToastPrimitive.Provider>
    );
}
