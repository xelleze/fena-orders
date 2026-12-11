# @orders/domain

Pure business rules shared by the API, the web app and the database schema: constants, limits,
validation patterns, permission tables. No I/O and no framework imports.

Add one module per concept (e.g. `order.ts`), expose it as a subpath in `package.json` `exports`
(e.g. `"./order"`), and add a `"typecheck": "tsc --noEmit"` script. Consumers import `@orders/domain/order`.
