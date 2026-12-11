import { Result } from "@orders/errors";
import { eq, sql } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB } from "../index";
import { customers } from "../schema";

/** Lower-cases with PostgreSQL, the same function that derives `email_normalized`. */
export async function findCustomerContextByEmail(db: DB, trimmedEmail: string) {
    const result = await dbQuery(
        db
            .select({
                id: customers.id,
                name: customers.name,
                email: customers.email,
                deliveryCountry: customers.deliveryCountry,
                orderCurrency: customers.orderCurrency,
            })
            .from(customers)
            .where(eq(customers.emailNormalized, sql`lower(${trimmedEmail})`))
            .limit(1),
    );
    return result.ok ? Result.ok(result.value[0]) : result;
}
