"use client";

import { cn } from "./utils";
import { Label } from "./label";

function Field({ className, ...props }: React.ComponentProps<"div">) {
    return (
        <div
            role="group"
            data-slot="field"
            className={cn(
                "group/field flex w-full flex-col gap-2 data-[invalid=true]:text-destructive *:w-full [&>.sr-only]:w-auto",
                className,
            )}
            {...props}
        />
    );
}

function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
    return (
        <Label
            data-slot="field-label"
            className={cn(
                "group/field-label peer/field-label flex w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50 has-data-checked:border-primary/30 has-data-checked:bg-primary/5 has-[>[data-slot=field]]:rounded-lg has-[>[data-slot=field]]:border *:data-[slot=field]:p-2.5",
                "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col",
                className,
            )}
            {...props}
        />
    );
}

function FieldError({
    className,
    children,
    errors,
    ...props
}: React.ComponentProps<"div"> & {
    errors?: Array<{ message?: string } | undefined>;
}) {
    const content = (() => {
        if (children) {
            return children;
        }

        if (!errors?.length) {
            return null;
        }

        const uniqueErrors = [...new Map(errors.map((error) => [error?.message, error])).values()];

        if (uniqueErrors?.length === 1) {
            return uniqueErrors[0]?.message;
        }

        return (
            <ul className="ml-4 flex list-disc flex-col gap-1">
                {uniqueErrors.map(
                    (error) => error?.message && <li key={error.message}>{error.message}</li>,
                )}
            </ul>
        );
    })();

    if (!content) {
        return null;
    }

    return (
        <div
            role="alert"
            data-slot="field-error"
            className={cn("font-normal text-destructive", className)}
            {...props}
        >
            {content}
        </div>
    );
}

export { Field, FieldLabel, FieldError };
