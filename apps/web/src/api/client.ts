import { treaty } from "@elysia/eden";
import type { App } from "@orders/api";

const API_URL = new URL(import.meta.env.VITE_API_URL, window.location.origin).href;
export const api = treaty<App>(API_URL, { fetch: { credentials: "include" }, parseDate: false });
