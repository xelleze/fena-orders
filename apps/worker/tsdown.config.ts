import { cp } from "node:fs/promises";
import { defineConfig } from "tsdown";

export default defineConfig({
    entry: ["src/main.ts", "src/migrate.ts", "src/seed.ts"],
    platform: "node",
    format: "esm",
    noExternal: [/^@orders\//u],
    dts: false,
    onSuccess: async () => {
        await cp("../../packages/db/migrations", "dist/migrations", { recursive: true });
        await cp("../../packages/db/seed/seed-data", "dist/seed-data", { recursive: true });
    },
});
