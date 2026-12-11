import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { DB } from "./index";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("./migrations", import.meta.url));

export function migrateDatabase(db: DB) {
    return migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
