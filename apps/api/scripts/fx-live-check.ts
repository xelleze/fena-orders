import { formatDecimal } from "@orders/domain/decimal";
import { utcDateText } from "@orders/domain/fx";
import { createFrankfurterProvider } from "@orders/providers/frankfurter";

const provider = createFrankfurterProvider({
    baseUrl: process.env.FRANKFURTER_BASE_URL,
    clock: () => new Date(),
});
const result = await provider.fetchGbpEur();

if (result.ok) {
    console.log(
        `frankfurter GBP/EUR ${formatDecimal(result.value.rate)} observed ${utcDateText(result.value.observedAt)}`,
    );
} else {
    console.error(
        `frankfurter check failed: ${result.error.reason} (retryable: ${result.error.retryable})`,
    );
    process.exitCode = 1;
}
