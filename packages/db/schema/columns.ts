import { sql } from "drizzle-orm";
import { bigint, snakeCase, timestamp, uuid } from "drizzle-orm/pg-core";

export const pgTable = snakeCase.table;

export const uuidV7 = () => uuid().default(sql`uuidv7()`);

export const minorUnits = () => bigint({ mode: "bigint" });

export const timestamptz = () => timestamp({ withTimezone: true, mode: "date" });

export const createdAt = () => timestamptz().notNull().defaultNow();

export const updatedAt = () =>
    timestamptz()
        .notNull()
        .defaultNow()
        .$onUpdate(() => sql`now()`);
