import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "unit",
                    include: [
                        "apps/*/src/**/*.test.ts",
                        "packages/*/**/*.test.ts",
                        "tests/unit/**/*.test.ts",
                    ],
                    exclude: ["**/node_modules/**", "**/*.int.test.ts"],
                },
            },
            {
                test: {
                    name: "integration",
                    include: ["tests/integration/**/*.int.test.ts"],
                    globalSetup: ["tests/support/global-setup.ts"],
                    fileParallelism: false,
                    testTimeout: 30_000,
                    hookTimeout: 60_000,
                },
            },
        ],
    },
});
