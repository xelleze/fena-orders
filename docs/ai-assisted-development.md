# AI-assisted development

Two AI tools were used, with different responsibilities. The engineer owned the requirements,
every decision and every commit. This page describes how, with representative examples; it is not
a full log.

| Tool                                  | Responsibility                                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ChatGPT                               | Requirements analysis, architectural consultation, implementation planning, and reviewing Claude Code's reports                                   |
| Claude Code (with Claude Opus 5.5)    | Implementation and verification in the repository: writing code, tests and documentation, running the quality gates, and reporting results. Its commits carry a `Co-Authored-By` trailer |
| Engineer                              | Every requirement and design decision, the scope of each task, acceptance of each result, and approval of every commit                                                              |

## Workflow

1. **Requirements analysis (ChatGPT).** The brief was analysed into business rules and, more
   importantly, into the questions it leaves open: coupon ownership, stacking and rounding, FX,
   refund windows, idempotency, expiry races. The engineer decided each one. The result is
   [business-requirements.md](business-requirements.md), where every rule has an id that code,
   tests and ADRs refer to.
2. **Planning (ChatGPT and the engineer).** The work was split into a sequence of scoped tasks:
   foundation, schema, read APIs, pricing, orders and payments, notifications and refunds, web
   app, final verification. Each brief stated the goal, the decisions it could rely on, what it
   must not decide, the verification expected, and a report separating implemented, simulated and
   unverified work.
3. **Implementation (Claude Code)** in the real repository, against its quality gates: format,
   lint, typecheck, knip, unit tests, integration tests against real PostgreSQL and pg-boss,
   Playwright, and the Compose smoke test. [AGENTS.md](../AGENTS.md) holds the standing
   instructions it follows.
4. **Review (the engineer, with ChatGPT).** Claude Code's reports and diffs were reviewed,
   corrections were sent where needed, and changes were committed only after the engineer accepted
   them. Technical decisions were recorded as ADRs.

## Engineering oversight

- **Decisions stayed with the engineer.** The AI tools proposed options with trade-offs; the
  engineer chose, for example, a global coupon model instead of per-customer codes (CPN-01), no
  inventory reservation (INV-01), and an inclusive 30-day refund window (REF-01).
- **Risk-based tests, not coverage targets.** Concurrency, payment against expiration, idempotent
  replay and transactional enqueueing are tested against real PostgreSQL and pg-boss, because mocks
  would not prove them. Key tests were checked to fail when the rule they guard is broken.
- **Reports had to state what was not verified.** For example, Linux signal handling is verified
  in containers because the development machine runs Windows, and GitHub Actions is reported as
  unverified until a run is observed.
- **No real data or credentials** anywhere in the workflow.

## Challenging complexity

By the end of implementation the repository had grown beyond what a take-home assessment needs.
The engineer asked Claude Code for a critical simplification pass, while keeping the guarantees
that matter:

> This is a take-home assessment, not a production commerce platform. Critically evaluate the
> implementation and remove unnecessary complexity while preserving meaningful engineering
> guarantees.
>
> Do not pursue an arbitrary reduction in test count or lines of code. […] Keep the cleanup
> proportionate to the assessment.

Claude Code proposed and made the changes; the engineer reviewed and accepted them. The pass
removed:

- **Unused code:** eight UI components and theme tokens left over from the starter template, an
  unused package, a queue that existed only for tests, and unused error helpers.
- **Redundant tests:** API tests that repeated validation cases already covered by unit tests, and
  a migration test duplicated elsewhere. The integration suite went from 240 to 215 tests, with
  money, concurrency, idempotency, expiry and recovery coverage unchanged.
- **Unnecessary configuration:** logical-replication settings on the development database, a
  second migration command that skipped queue provisioning, and an unused deployment file.
- **Excessive documentation:** the business requirements, which had grown as a baseline plus
  later decisions superseding it, were rewritten as one rule set at about 40% of the size.

When the cleanup was accepted, the engineer closed the work off:

> We are preparing the finished assessment for submission, not continuing development.

## AI output that was checked or corrected

| Area                 | What happened                                                                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency pinning   | A `^1.0.0-rc.6` range for Drizzle installed `1.0.0-rc.5-ab785fc`. Review found the cause: in semver, the alphanumeric prerelease identifier `5-ab785fc` sorts above `6`. The tested build is now pinned exactly in every manifest |
| Coupon codes         | Normalizing by upper-casing first let Unicode case mappings (`ß` → `SS`, `ﬀ` → `FF`) turn an invalid code into a valid one. Codes are now validated before upper-casing, and a database constraint enforces the same alphabet (CPN-02) |
| Zero-benefit coupons | Reviewing the pricing engine showed that a coupon matching only zero-priced lines was applied, and so would be redeemed at payment, while saving nothing. It is now ignored with the reason `no_monetary_benefit` (CPN-05)       |
| Job retention        | Final review found the business queues keeping failed jobs for 7 days instead of 30. Fixed, with a test that upgrades a database provisioned with the old options and checks that its queued jobs survive                         |
| Payment countdown    | The countdown used the browser clock. The API now returns `serverTime`, and a Playwright test sets the browser clock six minutes fast. With the fix disabled the test fails (`3:50` instead of about `10:00`); with it, it passes |
| Refund recovery      | The simulated refund provider always succeeds, so the "Retry refund" path had no browser test and could not be demonstrated. A Playwright test now creates a failed refund request and recovers it through the UI              |
