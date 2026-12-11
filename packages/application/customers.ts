import type { DB } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import { findCustomerContextByEmail } from "@orders/db/queries/customers";
import { isValidEmail, MAX_EMAIL_LENGTH } from "@orders/domain/customer";
import type { Currency, DeliveryCountry } from "@orders/domain/reference";
import { InvalidInputError, NotFoundError, Result, type ResultValue } from "@orders/errors";

export type CustomerDependencies = { db: DB };

/** Deliberately minimal: identification is not authentication, so nothing else is disclosed. */
export type CustomerContext = {
    name: string;
    deliveryCountry: DeliveryCountry;
    orderCurrency: Currency;
};

export async function identifyCustomer(
    { db }: CustomerDependencies,
    input: { email: string },
): Promise<ResultValue<CustomerContext, InvalidInputError | NotFoundError | DbError>> {
    const customer = await findCustomerByEmail({ db }, input.email);
    if (!customer.ok) return customer;
    const { name, deliveryCountry, orderCurrency } = customer.value;
    return Result.ok({ name, deliveryCountry, orderCurrency });
}

export async function findCustomerByEmail(
    { db }: CustomerDependencies,
    rawEmail: string,
): Promise<
    ResultValue<
        CustomerContext & { id: string; email: string },
        InvalidInputError | NotFoundError | DbError
    >
> {
    const email = rawEmail.trim();
    if (!isValidEmail(email)) {
        return Result.err(
            new InvalidInputError(
                `Enter a valid email address of at most ${MAX_EMAIL_LENGTH} characters.`,
            ),
        );
    }

    const customer = await findCustomerContextByEmail(db, email);
    if (!customer.ok) return customer;
    if (customer.value === undefined) return Result.err(new NotFoundError());
    return Result.ok(customer.value);
}
