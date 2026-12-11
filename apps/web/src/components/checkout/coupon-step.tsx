import { useForm } from "@tanstack/react-form";
import { type } from "arktype";
import type { CheckoutPreview } from "@/api/types";
import { DEMO_COUPONS } from "@/lib/demo";
import { formatMoney, formatPercent } from "@/lib/format";
import { IGNORED_COUPON_REASON } from "@/lib/status";
import { Badge } from "../badge";
import { Button } from "../button";
import { Field, FieldError, FieldLabel } from "../field";
import { Input } from "../input";
import { Panel, PanelBody, PanelHeader } from "../panel";

const MAX_COUPON_CODES = 5;

const CouponForm = type({
    code: type(/^[\w-]{1,64}$/u).configure({
        message: "Coupon codes use letters, digits, hyphens and underscores only",
    }),
});

export function CouponStep({
    codes,
    preview,
    disabled,
    onAdd,
    onRemove,
}: {
    codes: string[];
    preview: CheckoutPreview | undefined;
    disabled: boolean;
    onAdd: (code: string) => void;
    onRemove: (code: string) => void;
}) {
    const full = codes.length >= MAX_COUPON_CODES;
    const form = useForm({
        defaultValues: { code: "" },
        validators: {
            onSubmit: CouponForm,
            onSubmitAsync: ({ value }) =>
                codes.some((code) => code.toUpperCase() === value.code.toUpperCase())
                    ? { fields: { code: "This code is already added" } }
                    : undefined,
        },
        onSubmit: ({ value, formApi }) => {
            onAdd(value.code.toUpperCase());
            formApi.reset();
        },
    });

    return (
        <Panel aria-label="Coupons" className={disabled ? "opacity-60" : undefined}>
            <PanelHeader
                title="2. Coupons"
                description="Optional. Eligible coupons stack, and we tell you why any code can't be used."
            />
            <PanelBody className="flex flex-col gap-4">
                <form
                    noValidate
                    onSubmit={(event) => {
                        event.preventDefault();
                        void form.handleSubmit();
                    }}
                >
                    <form.Field name="code">
                        {(field) => {
                            const invalid = !field.state.meta.isValid;
                            return (
                                <Field data-invalid={invalid}>
                                    <FieldLabel htmlFor="coupon-code">Coupon code</FieldLabel>
                                    <div className="flex gap-2">
                                        <Input
                                            id="coupon-code"
                                            name={field.name}
                                            autoComplete="off"
                                            spellCheck={false}
                                            className="h-9 text-sm uppercase placeholder:normal-case"
                                            placeholder={
                                                full ? "Coupon limit reached" : "e.g. WELCOME10"
                                            }
                                            value={field.state.value}
                                            disabled={disabled || full}
                                            aria-invalid={invalid}
                                            onBlur={field.handleBlur}
                                            onChange={(event) =>
                                                field.handleChange(event.target.value.trim())
                                            }
                                        />
                                        <Button
                                            type="submit"
                                            variant="outline"
                                            size="lg"
                                            disabled={disabled || full}
                                        >
                                            Apply
                                        </Button>
                                    </div>
                                    <FieldError
                                        errors={field.state.meta.errors.map((error) =>
                                            typeof error === "string" ? { message: error } : error,
                                        )}
                                    />
                                </Field>
                            );
                        }}
                    </form.Field>
                </form>

                {codes.length > 0 && (
                    <ul role="list" aria-label="Entered coupons" className="flex flex-col gap-2">
                        {codes.map((code) => (
                            <CouponRow
                                key={code}
                                code={code}
                                preview={preview}
                                onRemove={() => onRemove(code)}
                            />
                        ))}
                    </ul>
                )}
                <p className="text-meta text-zinc-500">Demo coupons: {DEMO_COUPONS}.</p>
            </PanelBody>
        </Panel>
    );
}

function CouponRow({
    code,
    preview,
    onRemove,
}: {
    code: string;
    preview: CheckoutPreview | undefined;
    onRemove: () => void;
}) {
    const applied = preview?.appliedCoupons.find((coupon) => coupon.code === code);
    const ignored = preview?.ignoredCoupons.find((coupon) => coupon.code === code);
    let description = "Checked when your order is priced";
    if (preview && applied) {
        description = `${formatPercent(applied.discountRateBps)} off ${applied.category ?? "all items"}: saves ${formatMoney(applied.discountMinor, preview.currency)}`;
    } else if (ignored) {
        description = IGNORED_COUPON_REASON[ignored.reason];
    }

    return (
        <li
            className="flex items-center justify-between gap-3 rounded-tile bg-zinc-50 px-3 py-2"
            data-testid={`coupon-${code}`}
        >
            <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-meta font-semibold text-zinc-900">{code}</span>
                    {applied && <Badge tone="success">Applied</Badge>}
                    {ignored && <Badge tone="neutral">Not applied</Badge>}
                </div>
                <p className="text-meta text-zinc-600">{description}</p>
            </div>
            <Button
                variant="ghost"
                size="sm"
                onClick={onRemove}
                aria-label={`Remove coupon ${code}`}
            >
                Remove
            </Button>
        </li>
    );
}
