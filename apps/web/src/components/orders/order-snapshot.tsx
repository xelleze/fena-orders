import type { OrderDetails } from "@/api/types";
import { COUNTRY_NAMES } from "@/lib/format";
import { Panel, PanelBody, PanelHeader } from "../panel";
import { fromOrderLine, LineItems, TotalsTable } from "./price-breakdown";

export function OrderSnapshot({
    order,
    title = "Order summary",
}: {
    order: OrderDetails;
    title?: string;
}) {
    return (
        <Panel aria-label={title}>
            <PanelHeader
                title={title}
                description={`${order.currency} · delivery to ${COUNTRY_NAMES[order.deliveryCountry]} · prices fixed when the order was placed`}
            />
            <PanelBody className="flex flex-col gap-4">
                <LineItems lines={order.lines.map(fromOrderLine)} currency={order.currency} />
                <TotalsTable
                    totals={order.totals}
                    currency={order.currency}
                    vatRateBps={order.vatRateBps}
                    className="border-t border-zinc-100 pt-4"
                />
            </PanelBody>
        </Panel>
    );
}
