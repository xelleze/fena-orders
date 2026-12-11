import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { relations } from "./schema";

export { DrizzleQueryError } from "drizzle-orm";

export type DatabaseOptions = {
    connectionString: string;
    maxConnections: number;
    applicationName: string;
    onPoolError?: (error: Error) => void;
};

export function createDatabase(options: DatabaseOptions) {
    const pool = new Pool({
        connectionString: options.connectionString,
        max: options.maxConnections,
        application_name: options.applicationName,
    });

    // An idle client losing its connection emits on the pool; unhandled, that crashes the process.
    pool.on("error", (error) => options.onPoolError?.(error));

    const db = drizzle({ client: pool, relations });

    return {
        db,
        pool,
        close: () => pool.end(),
    };
}

export type Database = ReturnType<typeof createDatabase>;
export type DB = Database["db"];
export type TX = Parameters<DB["transaction"]>[0] extends (arg: infer T) => unknown ? T : never;
