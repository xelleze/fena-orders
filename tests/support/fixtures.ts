import { pgTable, text } from "drizzle-orm/pg-core";

export const testFixture = pgTable("test_fixture", {
    id: text().primaryKey(),
    note: text().notNull(),
});

export const CREATE_TEST_FIXTURE_TABLE = `
    CREATE TABLE IF NOT EXISTS test_fixture (
        id text PRIMARY KEY,
        note text NOT NULL
    )
`;
