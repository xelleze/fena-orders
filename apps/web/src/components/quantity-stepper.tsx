import { Button } from "./button";

export function QuantityStepper({
    label,
    value,
    max,
    onChange,
}: {
    label: string;
    value: number;
    max: number;
    onChange: (value: number) => void;
}) {
    return (
        <div role="group" aria-label={`Quantity of ${label}`} className="inline-flex items-center">
            <Button
                variant="outline"
                size="icon"
                aria-label={`Decrease quantity of ${label}`}
                disabled={value <= 1}
                onClick={() => onChange(value - 1)}
            >
                <span aria-hidden="true" className="text-base leading-none">
                    −
                </span>
            </Button>
            <output
                aria-live="polite"
                aria-label={`${label} quantity`}
                className="w-10 text-center font-medium tabular-nums"
            >
                {value}
            </output>
            <Button
                variant="outline"
                size="icon"
                aria-label={`Increase quantity of ${label}`}
                disabled={value >= max}
                onClick={() => onChange(value + 1)}
            >
                <span aria-hidden="true" className="text-base leading-none">
                    +
                </span>
            </Button>
        </div>
    );
}
