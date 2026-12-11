import { InvalidInputError, Result, type ResultValue } from "@orders/errors";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

const MAX_CURSOR_LENGTH = 1_024;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true });

const INVALID_CURSOR = "The pagination cursor is invalid.";

export function encodeCursor(lastId: string) {
    return Buffer.from(lastId, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): ResultValue<string, InvalidInputError> {
    if (cursor.length > MAX_CURSOR_LENGTH || !BASE64URL.test(cursor)) {
        return Result.err(new InvalidInputError(INVALID_CURSOR));
    }

    let lastId: string;
    try {
        lastId = utf8.decode(Buffer.from(cursor, "base64url"));
    } catch {
        return Result.err(new InvalidInputError(INVALID_CURSOR));
    }

    if (lastId.trim() === "" || encodeCursor(lastId) !== cursor) {
        return Result.err(new InvalidInputError(INVALID_CURSOR));
    }
    return Result.ok(lastId);
}

export function isValidPageSize(limit: number) {
    return Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE_SIZE;
}
