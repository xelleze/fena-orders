import { dbQuery } from "@orders/db/errors";
import { sql } from "drizzle-orm";
import { database } from "../utils/database";

export function checkDatabase() {
    return dbQuery(database.db.execute(sql`select 1`));
}
