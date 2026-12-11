import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SeedSource } from "./plan";

export { applySeed, type SeedSummary } from "./apply";
export { planSeed, type SeedPlan, type SeedProblem, type SeedSource } from "./plan";

export const SYNTHETIC_SEED_DIRECTORY = fileURLToPath(
    new URL("./seed-data/synthetic", import.meta.url),
);

export async function readSeedSource(directory: string): Promise<SeedSource> {
    const [customers, products] = await Promise.all(
        ["customers.json", "products.json"].map(
            async (file) => JSON.parse(await readFile(join(directory, file), "utf8")) as unknown,
        ),
    );
    return { customers, products };
}
