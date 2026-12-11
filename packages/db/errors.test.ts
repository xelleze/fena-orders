import { ErrorCode } from "@orders/errors";
import { DrizzleQueryError } from "drizzle-orm";
import { DatabaseError } from "pg";
import { describe, expect, it } from "vitest";
import { DatabaseUnavailableError, parseDbError, UniqueConstraintError } from "./errors";

function postgresError(code: string) {
    const error = new DatabaseError(`postgres error ${code}`, 0, "error");
    error.code = code;
    return new DrizzleQueryError("select 1", [], error);
}

function networkError(code: string) {
    return new DrizzleQueryError("select 1", [], Object.assign(new Error(`connect ${code}`), { code }));
}

describe("parseDbError", () => {
    it.each(["08006", "08001", "53300", "57P01", "57P03", "40001", "40P01"])(
        "classifies SQLSTATE %s as temporarily unavailable",
        (code) => {
            const error = parseDbError(postgresError(code));

            expect(error).toBeInstanceOf(DatabaseUnavailableError);
            expect(error.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
        },
    );

    it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND"])(
        "classifies the network failure %s as temporarily unavailable",
        (code) => expect(parseDbError(networkError(code))).toBeInstanceOf(DatabaseUnavailableError),
    );

    it("classifies pool connection timeouts and terminated connections as temporarily unavailable", () => {
        for (const message of ["timeout exceeded when trying to connect", "Connection terminated unexpectedly"]) {
            expect(parseDbError(new DrizzleQueryError("select 1", [], new Error(message)))).toBeInstanceOf(
                DatabaseUnavailableError,
            );
        }
    });

    it.each(["42P01", "42703", "22P02", "XX000"])("treats SQLSTATE %s as an internal failure", (code) => {
        const error = parseDbError(postgresError(code));

        expect(error).not.toBeInstanceOf(DatabaseUnavailableError);
        expect(error.code).toBe(ErrorCode.DB_ERROR);
        expect(error.toApiError()).toEqual({ code: ErrorCode.INTERNAL, message: "Something went wrong." });
    });

    it("keeps constraint violations distinct from availability", () => {
        expect(parseDbError(postgresError("23505"))).toBeInstanceOf(UniqueConstraintError);
    });
});
