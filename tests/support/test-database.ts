import { randomBytes } from "node:crypto";
import { Client, escapeIdentifier, type Pool } from "pg";

export const TEST_DATABASE_URL =
    process.env.TEST_DATABASE_URL ?? "postgres://dev:dev@localhost:5432/orders_test";

const TEST_DATABASE_SUFFIX = "_test";

function databaseNameOf(connectionString: string) {
    return decodeURIComponent(new URL(connectionString).pathname.replace(/^\//u, ""));
}

export class NonTestDatabaseError extends Error {
    override readonly name = "NonTestDatabaseError";
}

export function assertTestDatabase(connectionString: string) {
    const name = databaseNameOf(connectionString);
    if (!name.endsWith(TEST_DATABASE_SUFFIX)) {
        throw new NonTestDatabaseError(
            `Refusing a destructive test operation on database "${name}": its name must end with "${TEST_DATABASE_SUFFIX}".`,
        );
    }
}

export async function ensureTestDatabaseExists(connectionString: string) {
    assertTestDatabase(connectionString);
    const name = databaseNameOf(connectionString);
    const maintenanceUrl = new URL(connectionString);
    maintenanceUrl.pathname = "/postgres";

    const client = new Client({ connectionString: maintenanceUrl.toString() });
    await client.connect();
    try {
        const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
        if (existing.rowCount === 0)
            await client.query(`CREATE DATABASE ${escapeIdentifier(name)}`);
    } finally {
        await client.end();
    }
}

export async function resetTestData(pool: Pool) {
    assertTestDatabase(pool.options.connectionString ?? "");
    await pool.query("TRUNCATE test_fixture");
}

export async function countConnections(pool: Pool, applicationNamePrefix: string) {
    const result = await pool.query<{ count: string }>(
        `SELECT count(*) FROM pg_stat_activity
         WHERE datname = current_database() AND application_name LIKE $1`,
        [`${applicationNamePrefix}%`],
    );
    return Number(result.rows[0]?.count ?? 0);
}

export async function createScratchDatabase(label: string) {
    const name = `orders_${label}_${randomBytes(4).toString("hex")}_test`;
    const url = new URL(TEST_DATABASE_URL);
    url.pathname = `/${name}`;
    const connectionString = url.toString();
    assertTestDatabase(connectionString);

    const maintenanceUrl = new URL(TEST_DATABASE_URL);
    maintenanceUrl.pathname = "/postgres";
    const run = async (statement: string) => {
        const client = new Client({ connectionString: maintenanceUrl.toString() });
        await client.connect();
        try {
            await client.query(statement);
        } finally {
            await client.end();
        }
    };

    await run(`CREATE DATABASE ${escapeIdentifier(name)}`);
    return {
        connectionString,
        drop: () => run(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`),
    };
}
