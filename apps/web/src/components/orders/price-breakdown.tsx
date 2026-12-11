import type { CheckoutPreview, Currency, OrderLine, PriceLine } from "@/api/types";
import { formatMoney, formatPercent } from "@/lib/format";
import { cn } from "../utils";

type BreakdownLine = {
    productId: string;
    name: string;
    quantity: number;
    unitPriceMinor: number;
    subtotalMinor: number;
    netMinor: number;
    discounts: { couponCode: string; discountRateBps: number; discountMinor: number }[];
    convertedFrom: { currency: Currency; unitPriceMinor: number; rate: string } | null;
};

type Totals = CheckoutPreview["totals"];

export function fromPreviewLine(line: PriceLine): BreakdownLine {
    return {
        ...line,
        convertedFrom: line.conversion && {
            currency: line.conversion.sourceCurrency,
            unitPriceMinor: line.conversion.sourceUnitPriceMinor,
            rate: line.conversion.exchangeRate,
        },
    };
}

export function fromOrderLine(line: OrderLine): BreakdownLine {
    return {
        ...line,
        convertedFrom: line.conversion && {
            currency: line.conversion.sourceCurrency,
            unitPriceMinor: line.conversion.sourceUnitPriceMinor,
            rate: line.conversion.rate,
        },
    };
}

export function LineItems({ lines, currency }: { lines: BreakdownLine[]; currency: Currency }) {
    return (
        <ul role="list" className="divide-y divide-zinc-100">
            {lines.map((line) => (
                <li key={line.productId} className="flex flex-col gap-1 py-3 first:pt-0">
                    <div className="flex items-baseline justify-between gap-4">
                        <p className="min-w-0 font-medium text-zinc-900">
                            {line.name}
                            <span className="ml-1.5 font-normal text-zinc-500">
                                × {line.quantity}
                            </span>
                        </p>
                        <p className="shrink-0 whitespace-nowrap text-zinc-900 tabular-nums">
                            {line.discounts.length > 0 && (
                                <s className="mr-2 text-zinc-400">
                                    {formatMoney(line.subtotalMinor, currency)}
                                </s>
                            )}
                            {formatMoney(line.netMinor, currency)}
                        </p>
                    </div>
                    <p className="text-meta text-zinc-500 tabular-nums">
                        {formatMoney(line.unitPriceMinor, currency)} each
                        {line.convertedFrom && (
                            <>
                                {" · converted from "}
                                {formatMoney(
                                    line.convertedFrom.unitPriceMinor,
                                    line.convertedFrom.currency,
                                )}
                                {` at 1 GBP = ${line.convertedFrom.rate} EUR`}
                            </>
                        )}
                    </p>
                    {line.discounts.map((discount) => (
                        <p
                            key={discount.couponCode}
                            className="flex justify-between text-meta text-emerald-700 tabular-nums"
                        >
                            <span>
                                {discount.couponCode} ({formatPercent(discount.discountRateBps)}{" "}
                                off)
                            </span>
                            <span>−{formatMoney(discount.discountMinor, currency)}</span>
                        </p>
                    ))}
                </li>
            ))}
        </ul>
    );
}

export function TotalsTable({
    totals,
    currency,
    vatRateBps,
    className,
}: {
    totals: Totals;
    currency: Currency;
    vatRateBps: number;
    className?: string;
}) {
    return (
        <dl className={cn("flex flex-col gap-2 text-zinc-600 tabular-nums", className)}>
            <TotalRow label="Items subtotal" value={formatMoney(totals.subtotalMinor, currency)} />
            {totals.discountMinor > 0 && (
                <TotalRow
                    label="Discounts"
                    value={`−${formatMoney(totals.discountMinor, currency)}`}
                    className="text-emerald-700"
                />
            )}
            <TotalRow
                label="Shipping"
                value={
                    totals.shippingMinor === 0
                        ? "Free"
                        : formatMoney(totals.shippingMinor, currency)
                }
            />
            <TotalRow
                label={`VAT (${formatPercent(vatRateBps)})`}
                value={formatMoney(totals.vatMinor, currency)}
            />
            <div className="mt-1 flex items-baseline justify-between border-t border-zinc-200 pt-3 text-zinc-950">
                <dt className="text-title font-semibold">Total</dt>
                <dd className="text-lg font-semibold" data-testid="order-total">
                    {formatMoney(totals.totalMinor, currency)}
                </dd>
            </div>
        </dl>
    );
}

function TotalRow({
    label,
    value,
    className,
}: {
    label: string;
    value: string;
    className?: string;
}) {
    return (
        <div className={cn("flex justify-between gap-4", className)}>
            <dt>{label}</dt>
            <dd>{value}</dd>
        </div>
    );
}
