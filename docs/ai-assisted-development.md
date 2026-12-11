# AI-assisted development

AI was used throughout, as a planning partner and as an implementation agent (Claude Code). The
engineer owned the requirements, every decision and every commit. This page explains the workflow
and gives a few representative examples; it is not a full log.

## Workflow

1. **Requirements analysis.** The brief was analysed with AI into business rules and, more
   importantly, into the questions it leaves open: coupon ownership, stacking and rounding, FX,
   refund windows, idempotency, expiry races. The engineer decided each one in numbered rounds.
   The result is [business-requirements.md](business-requirements.md), where every rule has an id
   (for example `PAY-03`, `CPN-07`) and undecided policies are listed explicitly so that no agent
   could fill them in silently.
2. **Numbered implementation prompts.** Work was split into prompts 001 to 009, each with a goal,
   constraints, explicit non-goals and a required final report: foundation, schema, read APIs,
   pricing, orders and payments, notifications and refunds, web app, final verification. A prompt
   could not start work outside its scope or decide an open policy.
3. **Implementation by an agent**, in the real repository, with its quality gates: format, lint,
   typecheck, knip, unit and integration tests against real PostgreSQL, Playwright and the Compose
   smoke test.
4. **Review and approval.** The engineer reviewed each report and diff, accepted it or sent
   corrections (Prompt 005.1 was a correction round; Prompt 007 was accepted with corrections), and
   only then approved the commit.
   Each prompt's decisions were recorded as an ADR and as rule ids in the requirements.

## Engineer oversight

- **Decisions stayed with the engineer.** AI proposed options with trade-offs; the engineer chose,
  for example a global coupon model instead of per-customer codes (CPN-01), no inventory
  reservation (INV-01), and an inclusive 30-day refund window (RFD-01).
- **Risk-based tests, not coverage targets** (QA-01). Concurrency, payment against expiration,
  idempotent replay and transactional enqueue are tested against real PostgreSQL and pg-boss,
  because mocks would not prove them.
- **Reports had to state what was not verified.** For example, GitHub Actions is reported as
  unverified until a run is observed, and Linux signal handling is verified in containers because
  the development machine runs Windows.
- **No commit without approval**, and no real data or credentials anywhere in the workflow.

## Representative prompts

The final prompt, abridged:

> **Goal:** Finish Fena Orders and prepare it for submission as a complete full-stack engineering
> assessment. […]
>
> **Final corrections:** Align failed business queue job retention with the approved 30-day
> policy. Improve the payment countdown using authoritative server time to compensate for browser
> clock differences. Verify refund recovery and unresolved idempotent requests are handled safely
> by the frontend. Verify queue provisioning and migrations work on fresh and existing databases
> without destructive resets. Fix actual defects discovered during final verification. Do not
> undertake speculative refactoring, bundle optimization or infrastructure expansion.
>
> […] Report GitHub Actions as unverified unless an actual workflow run has been observed. […]
> Recommend a final commit message, but wait for approval before committing.

Every implementation prompt had the same shape: a goal, the decisions it may rely on, what it
must not decide, the verification expected, and a report that separates implemented, simulated
and unverified work.

## AI output that was verified or corrected

| Where | What happened |
|---|---|
| Dependency pinning (DEP-01) | A `^1.0.0-rc.6` range for Drizzle installed `1.0.0-rc.5-ab785fc`. Review found the cause: in semver, the alphanumeric prerelease identifier `5-ab785fc` sorts above `6`. The tested build was pinned exactly in every manifest |
| Coupon codes (CPC-01) | Normalizing by upper-casing first let Unicode case mappings (`ß` → `SS`, `ﬀ` → `FF`) turn an invalid code into a valid one. Codes are now validated before upper-casing, and a database constraint enforces the same alphabet |
| Zero-benefit coupons (ZB-01) | Reviewing the pricing engine showed that a coupon matching only zero-priced lines was applied, and so would be redeemed at payment, while saving nothing. The correction round ignores it with the reason `no_monetary_benefit` |
| Job retention (Prompt 009) | Final review found the business queues keeping failed jobs for 7 days against the approved 30. Fixed, with a new test that upgrades a database provisioned with the old options and checks that its queued jobs survive |
| Payment countdown (Prompt 009) | The countdown used the browser clock. The API now returns `serverTime`, and a Playwright test sets the browser clock six minutes fast. With the fix disabled the test fails (`3:50` instead of about `10:00`); with it, it passes |
| Refund recovery (Prompt 009) | The simulated refund provider always succeeds, so the "Retry refund" path had no browser test and could not be demonstrated. A Playwright test now creates a failed refund request and recovers it through the UI |
| Documentation (Prompt 009) | The README said the API's queue pool was set by `QUEUE_POOL_MAX`; the code fixes it at 2. Corrected while moving the section |
