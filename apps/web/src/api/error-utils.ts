export type ApiErrorPayload = {
    code: string;
    message: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

export function getApiErrorPayload(error: unknown): ApiErrorPayload | null {
    if (!isRecord(error) || !("value" in error) || !isRecord(error.value)) {
        return null;
    }

    const code = error.value.code;
    const message = error.value.message;

    if (typeof code !== "string" || typeof message !== "string") {
        return null;
    }

    return {
        code,
        message,
    };
}
