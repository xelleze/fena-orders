# Synthetic development data

These records are **synthetic**. They were written for local development and tests. They were not
supplied by Fena, and every email uses a reserved `example.*` domain.

They use the assessment's customer and product shapes, so the supplied files can replace them
(`SEED_DATA_DIR=/path/to/dir bun run db:seed`, with `customers.json` and `products.json`).

| Case                                     | Records                                                                            |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| GB/GBP, IE/EUR, GB/EUR, IE/GBP customers | `syn-cus-001` … `syn-cus-004`                                                      |
| Non-zero historical counters             | `syn-cus-001`, `syn-cus-003`, `syn-cus-004`                                        |
| Email needing trimming and case folding  | `syn-cus-003`                                                                      |
| Both prices                              | `syn-prd-001`, `-002`, `-005`, `-006`, `-007`                                      |
| GBP only                                 | `syn-prd-003`                                                                      |
| EUR only                                 | `syn-prd-004`                                                                      |
| No price (unavailable)                   | `syn-prd-008`                                                                      |
| Zero price                               | `syn-prd-005`                                                                      |
| Out of stock, no overselling             | `syn-prd-002`                                                                      |
| Out of stock, overselling allowed        | `syn-prd-006` (0), `syn-prd-003` (negative)                                        |
| Furniture, electronics, uncategorised    | `syn-prd-001`, `syn-prd-004`, `syn-prd-007`                                        |
| General coupons                          | `WELCOME10` (held by two customers, with identical definitions), `LOYAL12` (12.5%) |
| Category coupons                         | `FURN15` (furniture), `TECH20` (electronics)                                       |
| Expired coupon                           | `SUMMER25`                                                                         |
| Email that bounces (permanent failure)   | `syn-cus-005` (`+email-bounce`)                                                    |
| Email that fails twice, then is sent     | `syn-cus-006` (`+email-flaky`)                                                     |
