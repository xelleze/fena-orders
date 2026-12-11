export const MAX_EMAIL_LENGTH = 254;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function normalizeEmail(email: string) {
    return email.trim().toLowerCase();
}

/** Expects an already trimmed address. */
export function isValidEmail(email: string) {
    return email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email);
}
