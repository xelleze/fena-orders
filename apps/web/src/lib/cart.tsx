import { createContext, type ReactNode, use, useEffect, useState } from "react";
import type { Currency } from "@/api/types";

const STORAGE_KEY = "orders.cart";
const STORAGE_VERSION = 1;
export const MAX_QUANTITY_PER_PRODUCT = 100;

export type CartLine = { productId: string; quantity: number };
type CartState = { currency: Currency; lines: CartLine[] };

function isCartLine(value: unknown): value is CartLine {
    if (typeof value !== "object" || value === null) return false;
    const { productId, quantity } = value as Record<string, unknown>;
    return (
        typeof productId === "string" &&
        productId !== "" &&
        Number.isInteger(quantity) &&
        (quantity as number) > 0
    );
}

function parseStoredCart(value: unknown): CartState | null {
    if (typeof value !== "object" || value === null) return null;
    const { version, currency, lines } = value as Record<string, unknown>;
    if (version !== STORAGE_VERSION) return null;
    if (currency !== "GBP" && currency !== "EUR") return null;
    if (!Array.isArray(lines) || !lines.every((line) => isCartLine(line))) return null;
    return { currency, lines };
}

const EMPTY_CART: CartState = { currency: "GBP", lines: [] };

function readStoredCart(): CartState {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw === null) return EMPTY_CART;
        return parseStoredCart(JSON.parse(raw)) ?? EMPTY_CART;
    } catch {
        return EMPTY_CART;
    }
}

function writeStoredCart(state: CartState) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, ...state }));
    } catch {
        // Private browsing or a full quota: the cart still works for this page.
    }
}

const clampQuantity = (quantity: number) =>
    Math.min(MAX_QUANTITY_PER_PRODUCT, Math.max(1, Math.trunc(quantity)));

type CartContextValue = {
    currency: Currency;
    lines: CartLine[];
    itemCount: number;
    quantityOf: (productId: string) => number;
    add: (productId: string, quantity?: number) => void;
    setQuantity: (productId: string, quantity: number) => void;
    remove: (productId: string) => void;
    replace: (lines: CartLine[]) => void;
    clear: () => void;
    setCurrency: (currency: Currency) => void;
};

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
    const [state, setState] = useState(readStoredCart);

    useEffect(() => {
        writeStoredCart(state);
    }, [state]);

    useEffect(() => {
        const onStorage = (event: StorageEvent) => {
            if (event.key === STORAGE_KEY) setState(readStoredCart());
        };
        window.addEventListener("storage", onStorage);
        return () => window.removeEventListener("storage", onStorage);
    }, []);

    const value: CartContextValue = {
        currency: state.currency,
        lines: state.lines,
        itemCount: state.lines.reduce((sum, line) => sum + line.quantity, 0),
        quantityOf: (productId) =>
            state.lines.find((line) => line.productId === productId)?.quantity ?? 0,
        add: (productId, quantity = 1) =>
            setState((current) => {
                const existing = current.lines.find((line) => line.productId === productId);
                const lines = existing
                    ? current.lines.map((line) =>
                          line.productId === productId
                              ? { ...line, quantity: clampQuantity(line.quantity + quantity) }
                              : line,
                      )
                    : [...current.lines, { productId, quantity: clampQuantity(quantity) }];
                return { ...current, lines };
            }),
        setQuantity: (productId, quantity) =>
            setState((current) => ({
                ...current,
                lines: current.lines.map((line) =>
                    line.productId === productId
                        ? { ...line, quantity: clampQuantity(quantity) }
                        : line,
                ),
            })),
        remove: (productId) =>
            setState((current) => ({
                ...current,
                lines: current.lines.filter((line) => line.productId !== productId),
            })),
        replace: (lines) =>
            setState((current) => ({
                ...current,
                lines: lines.map((line) => ({ ...line, quantity: clampQuantity(line.quantity) })),
            })),
        clear: () => setState((current) => ({ ...current, lines: [] })),
        setCurrency: (currency) => setState((current) => ({ ...current, currency })),
    };

    return <CartContext value={value}>{children}</CartContext>;
}

export function useCart() {
    const cart = use(CartContext);
    if (cart === null) throw new Error("useCart must be used inside <CartProvider>");
    return cart;
}
