import { type CustomerDependencies, identifyCustomer } from "@orders/application/customers";
import { type } from "arktype";
import { Elysia } from "elysia";
import { database } from "../utils/database";
import { errorResponse } from "../utils/errors";

const customers: CustomerDependencies = { db: database.db };

const IdentifyCustomerBody = type({ email: "string", "+": "reject" });

export const customersRouter = new Elysia({ prefix: "/customers" }).post(
    "/identify",
    {
        body: IdentifyCustomerBody,
        transform({ set }) {
            set.headers["cache-control"] = "no-store";
        },
    },
    async function identifyCustomerRoute({ body }) {
        const result = await identifyCustomer(customers, body);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    },
);
