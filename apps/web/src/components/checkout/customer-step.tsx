import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { type } from "arktype";
import { identifyCustomer } from "@/api/checkout";
import {
    describeApiError,
    getApiErrorStatus,
    retryTransportErrors,
    transportRetryDelay,
} from "@/api/error-utils";
import type { Customer } from "@/api/types";
import { DEMO_CUSTOMERS } from "@/lib/demo";
import { COUNTRY_NAMES } from "@/lib/format";
import { Button } from "../button";
import { Field, FieldError, FieldLabel } from "../field";
import { Input } from "../input";
import { LoadingSwap } from "../loading-spinner/LoadingSwap";
import { Panel, PanelBody, PanelHeader } from "../panel";

const IdentifyForm = type({
    email: type("string.email").configure({ message: "Enter a valid email address" }),
});

export type IdentifiedCustomer = Customer & { email: string };

export function CustomerStep({
    customer,
    onIdentified,
    onChange,
}: {
    customer: IdentifiedCustomer | null;
    onIdentified: (customer: IdentifiedCustomer) => void;
    onChange: () => void;
}) {
    const identify = useMutation({
        mutationFn: identifyCustomer,
        retry: retryTransportErrors,
        retryDelay: transportRetryDelay,
    });

    const form = useForm({
        defaultValues: { email: customer?.email ?? "" },
        validators: { onSubmit: IdentifyForm },
        onSubmit: async ({ value }) => {
            if (identify.isPending) return;
            try {
                const found = await identify.mutateAsync(value.email);
                onIdentified({ ...found, email: value.email });
            } catch {
                // The mutation's error state is shown below the field.
            }
        },
    });

    if (customer !== null) {
        return (
            <Panel aria-label="Customer">
                <PanelHeader
                    title="1. Customer"
                    action={
                        <Button variant="ghost" size="sm" onClick={onChange}>
                            Change
                        </Button>
                    }
                />
                <PanelBody className="flex flex-col gap-1">
                    <p className="font-medium text-zinc-950">Ordering as {customer.name}</p>
                    <p className="text-meta text-zinc-600">
                        {customer.email} · Delivers to {COUNTRY_NAMES[customer.deliveryCountry]} ·
                        Pays in {customer.orderCurrency}
                    </p>
                </PanelBody>
            </Panel>
        );
    }

    const notFound = identify.isError && getApiErrorStatus(identify.error) === 404;

    return (
        <Panel aria-label="Customer">
            <PanelHeader
                title="1. Customer"
                description="Orders are placed for existing customers. Enter the email on your account."
            />
            <PanelBody>
                <form
                    noValidate
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void form.handleSubmit();
                    }}
                >
                    <form.Field name="email">
                        {(field) => {
                            const invalid = field.state.meta.isTouched && !field.state.meta.isValid;
                            return (
                                <Field data-invalid={invalid || notFound}>
                                    <FieldLabel htmlFor={field.name}>Email address</FieldLabel>
                                    <div className="flex flex-col gap-2 sm:flex-row">
                                        <Input
                                            id={field.name}
                                            name={field.name}
                                            type="email"
                                            autoComplete="email"
                                            inputMode="email"
                                            spellCheck={false}
                                            className="h-9 text-sm"
                                            value={field.state.value}
                                            aria-invalid={invalid || notFound}
                                            aria-describedby="email-feedback"
                                            onBlur={field.handleBlur}
                                            onChange={(event) => {
                                                if (identify.isError) identify.reset();
                                                field.handleChange(event.target.value.trim());
                                            }}
                                        />
                                        <form.Subscribe selector={(state) => state.isSubmitting}>
                                            {(isSubmitting) => (
                                                <Button
                                                    type="submit"
                                                    size="lg"
                                                    disabled={isSubmitting}
                                                    className="sm:w-28"
                                                >
                                                    <LoadingSwap loading={isSubmitting}>
                                                        Continue
                                                    </LoadingSwap>
                                                </Button>
                                            )}
                                        </form.Subscribe>
                                    </div>
                                    <div id="email-feedback">
                                        <FieldError errors={field.state.meta.errors} />
                                        {identify.isError && (
                                            <FieldError>
                                                {notFound
                                                    ? "We couldn't find a customer with that email. Check it, or use one of the demo customers below."
                                                    : describeApiError(identify.error)}
                                            </FieldError>
                                        )}
                                    </div>
                                </Field>
                            );
                        }}
                    </form.Field>
                </form>
                <details className="mt-4 rounded-tile bg-zinc-50 px-3 py-2 text-meta text-zinc-600">
                    <summary className="cursor-default font-medium text-zinc-700">
                        Demo customers
                    </summary>
                    <ul role="list" className="mt-2 flex flex-col gap-1.5 pb-1">
                        {DEMO_CUSTOMERS.map((demo) => (
                            <li key={demo.email} className="flex flex-wrap items-center gap-x-2">
                                <button
                                    type="button"
                                    className="nav-focus-ring rounded font-medium text-zinc-900 underline underline-offset-2"
                                    onClick={() => {
                                        identify.reset();
                                        form.setFieldValue("email", demo.email);
                                    }}
                                >
                                    {demo.email}
                                </button>
                                <span className="text-zinc-500">{demo.description}</span>
                            </li>
                        ))}
                    </ul>
                </details>
            </PanelBody>
        </Panel>
    );
}
