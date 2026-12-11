import { Elysia } from "elysia";
import { errorResponse } from "../utils/errors";
import { checkDatabase } from "./health.service";

export const healthRouter = new Elysia({ prefix: "/health" }).get(
    "/",
    async function healthRoute() {
        const result = await checkDatabase();

        if (!result.ok) return errorResponse(result.error);

        return { status: "ok" as const };
    },
);
