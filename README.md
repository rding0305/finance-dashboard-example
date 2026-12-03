# Household finance dashboard

A phone-first dashboard for one household's money: balances and net worth, transactions,
monthly budgets per person, savings goals, insights, written reports, and a small stock
tracker. Bank data comes from Plaid (read-only); it runs on Vercel with MongoDB Atlas for
storage, and every stored record is encrypted.

This is a public copy of a personal project, shared as an example of the stack and design.
Names, account numbers and balances in tests and fixtures are made up. The design documents
under `docs/`, the changelog and the roadmap are not included, so links to them won't resolve.

To try it without any accounts, run the app against the built-in mock API:

```sh
npm install
MOCK_API=1 npx vite --port 5174
npm run check   # typecheck, lint, tests, build
```

## Architecture

- **Frontend:** Vite, React 19, TypeScript (strict), Tailwind v4. Mobile-first. Charts are small
  hand-written SVG (Recharts 3 would add 11 dependencies, including Redux, for one chart).
- **Backend:** Vercel serverless functions in `api/*.ts` (Node 22). Shared server code in `api/_lib/`.
  No separate server.
- **Shared logic:** pure, tested modules in `src/lib/*.ts`, used by both the browser and the API.
  Zod schemas in `src/lib/*Schemas.ts` validate every API write.
- **Storage:** MongoDB Atlas (free tier). Each record is encrypted with AES-256-GCM before it is
  stored, with the record id and kind as additional authenticated data.
- **Bank data:** Plaid Transactions product only, read-only. Sandbox until we explicitly switch.

### Code map

| Path                                                                                                         | What it holds                                                                           |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `src/lib/config.ts`                                                                                          | The time zone (`America/New_York`) and currency constants                               |
| `src/lib/money.ts`                                                                                           | Integer cents: Plaid conversion, sums, formatting, parsing typed input                  |
| `src/lib/dates.ts`                                                                                           | "Today" in New York time, month arithmetic, date validation                             |
| `src/lib/commonSchemas.ts`                                                                                   | Shared Zod primitives: cents, dates, months, notes                                      |
| `src/lib/plaidSchemas.ts`                                                                                    | Stored account and transaction shapes (Plaid part + your part)                          |
| `src/lib/txnMapping.ts`                                                                                      | Plaid transaction to stored Plaid part (cents, plain dates, category)                   |
| `src/lib/rules.ts`                                                                                           | Categorization rules: first match wins                                                  |
| `api/_lib/crypto.ts`                                                                                         | AES-256-GCM sealing with record-bound AAD; HMAC record ids; keyring                     |
| `api/_lib/store.ts`                                                                                          | Encrypted record store over a pluggable backend                                         |
| `api/_lib/mongoBackend.ts`                                                                                   | MongoDB backend (cached client, `records` collection)                                   |
| `api/_lib/memoryBackend.ts`                                                                                  | In-memory backend used by tests                                                         |
| `api/_lib/plaid.ts`                                                                                          | The only code that talks to Plaid: validated responses, safe errors                     |
| `api/_lib/items.ts`                                                                                          | Linked-bank record (holds the access token; server-only)                                |
| `api/_lib/sync.ts`                                                                                           | Sync engine: transactions, carry-over, rules, balances                                  |
| `api/_lib/locks.ts`                                                                                          | Expiring per-bank sync locks (memory and MongoDB with TTL)                              |
| `api/_lib/session.ts`                                                                                        | Session JWT and `__Host-session` cookie                                                 |
| `api/_lib/password.ts`                                                                                       | Constant-time credential check                                                          |
| `api/_lib/rateLimit.ts`                                                                                      | Login rate-limit counters (memory and MongoDB with TTL)                                 |
| `api/_lib/http.ts`                                                                                           | JSON responses, origin check, bounded body parsing, session gate                        |
| `api/_lib/log.ts`                                                                                            | Structured JSON logs with redaction                                                     |
| `api/_lib/env.ts`                                                                                            | Validated server env; errors name variables, never values                               |
| `api/_lib/context.ts`                                                                                        | Builds production dependencies once per warm function                                   |
| `api/_lib/routes/auth.ts`                                                                                    | Login, logout, log out everywhere, session check (logic and tests)                      |
| `api/_lib/routes/plaidLink.ts`                                                                               | Link a bank, reconnect (update mode), remove a bank                                     |
| `api/_lib/routes/plaidWebhook.ts`                                                                            | Verified Plaid webhooks: sync, reconnect status, new accounts                           |
| `api/_lib/routes/syncRoutes.ts`                                                                              | Nightly cron and the Refresh button                                                     |
| `api/_lib/webhookVerify.ts`                                                                                  | Plaid webhook JWT verification and the key cache                                        |
| `api/auth.ts`, `api/plaid-link.ts`, `api/plaid-webhook.ts`, `api/cron-sync.ts`, `api/sync.ts`, `api/data.ts` | Vercel entries; each only wires production dependencies                                 |
| `api/_lib/routes/data.ts`, `edit.ts`                                                                         | `GET /api/data` (everything a screen shows) and `POST /api/edit/:action` (every change) |
| `api/_lib/budgets.ts`, `settings.ts`                                                                         | Month limits (carried forward), categories, threshold, retired categories               |
| `src/lib/categories.ts`, `budget.ts`, `headline.ts`, `networth.ts`, `split.ts`, `txnFilter.ts`               | The numbers and sentences the screens show; pure and tested                             |
| `src/app/`                                                                                                   | App shell (tabs/rail), routes, session, API client, theme, shared UI                    |
| `src/features/auth/SignIn.tsx`                                                                               | Sign-in screen                                                                          |
| `src/features/more/`, `src/features/banks/`                                                                  | More: Banks (link, reconnect, remove, refresh), Appearance, Sign out                    |
| `src/styles/tokens.css`                                                                                      | Color tokens (light and dark) and the type scale; contrast-tested                       |
| `src/lib/dataSchemas.ts`                                                                                     | Shapes `/api/data` returns, validated by the browser                                    |
| `src/lib/relativeTime.ts`                                                                                    | "Synced 5 minutes ago" text and the 36-hour stale rule                                  |
| `public/theme.js`                                                                                            | Applies the saved appearance before first paint (CSP forbids inline scripts)            |
| `api/tsconfig.json`                                                                                          | Makes Vercel compile functions with the server (Node) settings                          |

**Every file directly in `api/` is deployed as a public function.** Route logic and all tests live
under `api/_lib/`, which Vercel does not deploy; a test enforces this.

### Screens and design

- **Direction:** the household ledger as plain sentences. One large sentence per screen; quiet
  grouped lists, no shadows. Colors come only from `src/styles/tokens.css` (Mist, Cobalt, Pine,
  Mulberry, light and dark); a test checks every text color against WCAG AA on both backgrounds.
- **Type:** Atkinson Hyperlegible Next, self-hosted (no requests to Google), 13/16/20/25/31/39 px.
  Its tabular figures (`tnum`) were checked in the font file and in the browser; numbers use the
  `tabular` class so amounts line up.
- **Layout:** one column capped at 640 px; tabs at the bottom on a phone, a left rail from 768 px.
  Touch targets are at least 44 px; focus is a Cobalt outline; reduced motion is respected.
- **Appearance:** More > Appearance: match this device (default), Light or Dark, saved on this
  device only.
- **Screens:** Month (the headline sentence, each category's bar with a pace tick, money left per
  day, unbudgeted spending and the total; limits per month), Transactions (search, filters, a
  date-grouped list, and an edit sheet for category, notes, splits that must add up to the cent,
  and "Make a rule"), Accounts (net worth as a sentence, balances by bank, "Count in net worth"),
  More (Banks, Rules, Categories, Tools, Appearance, Sign out), and Insights (below).
- **Regression Explorer (More > Tools):** fits an Elastic Net (alpha, L1 ratio; 0 = Ridge,
  1 = Lasso) to any numeric CSV or JSON file the person picks, or to "Load from app data":
  monthly spending by category for the last 12 full months (follows the person switcher) or
  "Watchlist table" (close, 52-week range position, returns, yield, price-to-earnings and the
  "More numbers" figures, named as in the Watchlist CSV; built from
  `/api/data` in `src/lib/appTables.ts`; docs/SHARES_SPEC.md, decision 5, reversed 2026-11-29).
  Files are read in the browser and never uploaded. Rows with a blank target but every feature
  filled in get a prediction from the fit in their own table. Math in `src/lib/regression.ts`
  (pure, tested); limits 10,000 rows, 100 columns, 250,000 numbers.
  - **Engine:** `prepareModel` scales features (z-scores, or ranks in [-1, 1] within an optional
    period/group column, with blank cells optionally set to 0; ranks are taken over every row
    with a value, held-out rows included, so CV scores under rank scaling run slightly optimistic;
    periods run in number, date or first-seen order) and builds row weights
    (exponential time decay by rows or periods); `fitDesign` runs coordinate descent on the
    weighted Gram matrix of [intercept, standardized features], reused while alpha and the L1
    ratio move. Options: a 2-pass Huber IRLS (σ = 1.4826·MAD of the first fit's residuals,
    weights min(1, 1.345σ/|e|); two passes cut a wild value's pull roughly tenfold, they don't
    remove it), and non-negative weights (updates clamped at 0). R² and RMSE count every row once.
  - **Order on the screen:** Data, Saved setups, Fit (what's being predicted, R² and RMSE, alpha,
    the L1 ratio and auto-tune, then the plot and weights), Model (calculated columns, target,
    features, advanced settings) and Rows (badges and every row).
  - **Panel starter and past-return note** (`regressionStarter.ts`; the only two places a column
    is known by name). When the data has the historical panel's `Period`,
    `Target_Fwd_1Q_VolScaled` and ten features, "Use the panel starter setup" sets that target
    and those features, ranked within `Period` with blanks at the median, and auto-tunes by
    Spearman on blocked periods with a purge gap of 1 and the 1-SE rule. It says what differs
    from `scripts/evaluate_panel.py`: auto-tune's grid goes up to L1 ratio 1, and every quarter
    in the file is fitted, the held-out ones included. When the target is a past return (the
    watchlist table's total returns and return 12 to 1 months ago, the CSV's change since added,
    the panel's `Mom_12_1_Vol`), a note under "Predicting ..." says so and names any ticked
    features worked out from the same past prices.
  - **Auto-tune** (`autoTuneElasticNet`): L1 ratios 0, 0.05, 0.15, 0.3, 0.5, 1 with alpha 0 and
    0.001 to 1,000 at four a decade (156 pairs). Folds (`cvFolds`): random (rows shuffled with a
    fixed seed into 5 folds; leave-one-out under 15 rows) or contiguous blocked 5-fold (by rows,
    or by periods with a purge gap of 0 to 3 periods each side). Each fold standardizes, ranks and
    weights from its training rows; the Huber pass and sign limit apply per fold. Scored by
    pooled out-of-fold RMSE or mean Spearman across folds (with its standard error and rank ICIR =
    mean/sd); ties go to the larger alpha, then the earlier L1 ratio; the optional 1-SE rule takes
    the largest alpha at the best pair's L1 ratio within one standard error. The fit line shows
    the cross-validated RMSE and Spearman while the tuned pair and settings are unchanged. The
    biggest table tunes in about 0.5 s in tests, about 3 s with the Huber pass on.
  - **Calculated columns** (`applyDerived`): ratio, difference or natural log, picked from lists,
    never typed as a formula, so nothing runs as code; blank where an input is blank, B is 0,
    A ≤ 0 for a log, or the result isn't finite; at most 20, each able to use earlier ones;
    removing one removes those made from it.
  - **Saved setups** (`regression-presets` in localStorage, checked on read): the data's name,
    calculated columns, target, features, alpha, L1 ratio and advanced settings, never the data.
    A setup on an app table rebuilds it (for the person chosen now); one on a file asks for that
    file first.
  - **Every row** (`regressionRows.ts`): rank (#1 = highest fitted), name with its tags (e.g.
    Held), actual, fitted, residual and badges; every column sorts (fitted highest first to
    start); a name search and one filter pill at a time (All, a tag, a badge label). The first 20
    rows show at once, the rest on "Show all". It starts open and remembers being closed in this
    browser (`regression-rows-open`).
  - **Badges** (`regressionBadges.ts`): up to 10 rules on a row's fitted value or residual (top
    or bottom N% of rows, taking ceil(n × N / 100) with ties by row order, or ≥ / ≤ a number)
    that put a label in Pine or Mulberry beside matching rows in the row table. Saved with setups.
  - **Snapshots** (`regression-snapshots`): a run's name, settings, scores (cross-validated RMSE
    and Spearman when tuned), weights and every row's actual and fitted values. Unlike a setup, a
    snapshot holds the run's numbers; the page says so. At most 50, 0.5 MB each and 2 MB in all
    (counted in characters, as browsers count localStorage), so the other saved settings always
    have room; saving past that drops the oldest and names them. A snapshot also keeps its badge
    rules and each row's rank (by fitted value, 1 the highest) and badges. "Compare with
    previous" (`compareSnapshots`) lists, against the snapshot saved before it, the 10 biggest
    rank movers (rows matched by label, the nth repeat of a label with the nth), every row that
    took on or lost a badge, and the 10 biggest shifts in standardized weight.
- **Historical panel (offline, `scripts/build_historical_panel.py`):** a standalone Python tool,
  not part of the app, that builds `data/historical_panel.csv` (gitignored) for the Regression
  Explorer: one row per watchlist stock per quarter from 2016 Q1, ten point-in-time features
  (filings counted only if filed two business days before the quarter-end) and a forward
  one-quarter return, demeaned within the quarter and scaled by the volatility known then. Tickers
  come from the Watchlist CSV saved as `data/watchlist.csv`; Tiingo and SEC replies are cached in
  `data/cache/` so it resumes across hourly runs. Usage and caveats (survivorship) are at the top
  of the script; tests: `python -m unittest scripts/test_build_historical_panel.py`. It also
  writes `data/monthly_scores.csv`, the app's figures, score and rank at every month-end. A
  ticker whose company re-registered with the SEC under a new number is joined to its earlier
  filings (`PREDECESSOR_CIKS` in the script), and the run names tickers it had to leave out.
- **Round trips (offline, `scripts/round_trips.py`):** on the development months only, buys at
  each entry threshold and sells by each of ten exit rules, and reports how every round trip
  ended against the list and an index fund, with date splits, the biggest losers and a luck
  check (the same sweep with scores swapped between companies). Writes
  `data/evaluation/round_trips.md`; tests: `python -m unittest scripts/test_round_trips.py`.
- **The designs under test (`docs/PREREGISTRATION.md`):** two score designs and their pass rules,
  fixed before the code that tests them. `scripts/fetch_universe.py` fetches the prices and
  filings that test needs for every company on the universe list (several hourly runs),
  `scripts/design_signals.py` works out the raw signals, and `scripts/design_test.py` runs the
  portfolios and writes `data/designs/report.md`. The sealed 2021 to 2026 window is read only
  with `--sealed`.
- **Universe (offline, `scripts/build_universe.py`):** writes `data/universe.csv`, each year's 150
  largest US companies since 2010 by the market value their annual reports state (SEC data
  only, no prices), including companies that have since gone. First stage of testing the score
  on companies chosen without knowing how they turned out; the panel doesn't read it yet.
  Usage and limits are at the top of the script; tests:
  `python -m unittest scripts/test_build_universe.py`.
- **Evaluation (offline, `scripts/evaluate_panel.py`):** reads the panel and the month-end scores
  and writes `data/evaluation/report.md` (with the CSVs behind it): each figure's quarterly IC,
  the research report's ten features, your weights against simpler ones, returns by group and
  by Buy / Trim label, the same test among each quarter's 100 largest stocks at the time (to
  see how much of a result comes from the list being today's largest companies), five sell rules
  compared month by month (one tax-aware), and two Elastic Nets as a second opinion, out of fold
  and walk-forward. The last 8 quarters stay
  locked until `--final`. Details in docs/SHARES_SPEC.md ("Evaluating the score"); tests:
  `python -m unittest scripts/test_evaluate_panel.py`.
- **Playbook (`docs/PLAYBOOK.md`):** the household's own rules for using Shares: the allocation,
  the monthly Check-in routine, the buy and sell rules, and how the two offline scripts are used
  to test the score without fooling yourself. A document, not code.
- **Budget model:** the headline and "spent of … budgeted" compare spending in categories that
  have a limit with those limits. Spending without a limit has its own row and counts in the
  total, but never pushes the month "over". Refunds reduce spending; split parts count toward
  their own categories; income, transfers and loan payments never count.
- **Insights:** one row picks the period: This month, 3, 6 or 12 months, or Custom (any run of up
  to 13 months from the last 24). It opens with a sentence ("$X spent over the last 3 months, about
  $Y a month") and three figures (came in, spent, left over; transfers and card or loan payments
  count as neither), then spending by month (tap or drag across the chart, or use the arrow keys; a
  single month shows the 5 before it for comparison), **income** (regular take-home; income by
  month, each with the part from paychecks and how many paydays; income by source, paychecks first;
  and the paychecks found in the deposits), spending by category over the period,
  recurring charges as of the period's end (the same merchant 3+ times, evenly spaced weekly to
  yearly within a few days, amounts within 10%; credit card payments are left out, since the
  purchases already count), and unusual charges in the period (3× the merchant's usual and at
  least $25 more, once there are 3 earlier charges, or a first charge at or above a threshold you
  set, $200 by default). It always loads the 13 months ending with the period, so those checks have
  a year of history. **Download CSV** saves the period's transactions (one row per split part;
  merchant names and notes that start like a spreadsheet formula get a leading apostrophe). All of it
  is tested code in `src/lib/periods.ts`, `insights.ts` and `csv.ts`; no AI.
- **Month tab:** one month, three subtabs: **Budget**, **Transactions** and **Log**. The month name, arrows and
  **Pick a month** (a grid of the last 24 months) sit above both, and the month is kept in the
  address (`/?month=2026-10`, `/transactions?month=2026-10`), so switching subtabs keeps it.
  **Budgets roll over** within a budget year that starts each November (the first carry starts
  in December 2026; November 2026, the first month of per-person limits, doesn't count): what a category didn't spend carries into the next month and overspending comes off it
  (`carryInto` in `src/lib/budget.ts`), so a cost every few months fits the quieter months before
  it. A line's limit includes the carry, never below $0, and says how much came in. Month loads the
  budget year's earlier months to work it out; the summary and report facts use the same function.
  Tapping a budget line (or "Unbudgeted spending") opens the month's transactions in that category,
  newest first, with what they add up to: the same figure as the line, since both come from
  `spendingParts` in `src/lib/budget.ts`. Tapping one opens the same edit sheet as the
  Transactions subtab (notes, category, split, rule). Every screen reads one shared copy of the data
  and every edit reloads it, so a note added anywhere shows everywhere. The Transactions subtab
  shows the chosen month, with search and filters.
- **Log** (Month > Log): what happened, in your words: notes, income changes, big purchases, life
  events and goal changes, each with a date, an optional amount and whose it is. The chosen month's
  timeline also shows every transaction you've written a note on (tap one for the same edit sheet
  as Budget and Transactions) and plans added that month. **Compare** on an entry sets spending,
  income and what was left over per week in the 4, 8 or 12 weeks before it against the weeks from
  it on, and says when the after side is still short. Reports read the Log as context. Math in
  `src/lib/compare.ts`.
- **Plans** (tab): **goals** to save for (house, wedding, trip, emergency fund, a big purchase)
  with a target and a target month or a rough aim; **0% APR promotions** on a card, with end date and
  minimum payment; **expected income**; and **expected costs**, big bills that don't come every
  month (a refill every 3 months, insurance twice a year), with an optional budget line. Income and
  costs repeat once, monthly, every 3 or 6 months, or yearly; costs are paid from monthly money, so
  they don't touch the savings math, but the reports see them coming. Savings aren't earmarked per
  goal: the accounts that count as **savings** (savings, money market and CD accounts by default;
  tick or untick any bank or investment account under Savings) fill a ranked list of goals and
  promotions, **What your savings are for**, from the top: each is covered in full before the
  next gets anything, and what's left is "Everything else". Once both names are set, savings are
  split by whose they are: each person's fill their own list (their goals and 0% cards, and the
  joint goals), joint accounts fill the joint goals first, and a joint goal both lists reach is
  split in proportion to what each had left. A person's view shows their list; Combined, the
  joint list and a summary of each person's. An emergency fund starts
  at the top, then the soonest deadline, undated goals last; Move up and Move down change it, and a
  new item slots in by its deadline (`rankForSavings`, `fundFromSavings`). A dated item left short
  because later ones are ranked above it says so. In a person's view a joint goal leads with
  their own part ("Your savings put $X toward it. With Sam's $Y, ...") and its bar shows their
  part solid and the rest tinted; 0% cards have a bar too. **Paychecks** are found in the deposits (pay
  that repeats every week, 2 weeks, twice a month or monthly; `src/lib/paychecks.ts`), with
  **regular take-home** per month spreading each over the year, so a month with a third paycheck
  isn't a raise. The page opens with what that leaves
  to save each month, what the pool covers, and what was actually left over in the last 3 whole
  months, and warns about any 0% rate ending within 60 days. A promotion's balance is its card's,
  kept current by Plaid; a balance is typed only when part of the card's balance is on the offer or
  no card is linked. Each goal shows how much the savings cover and the monthly amount that covers
  the rest by its month; each promotion, the monthly payment that clears it (rounded up) and whether
  savings could pay it off. Plans belong to the household: every view shows them all, marked with
  whose each is. Done and cancelled ones fold away; deleting asks twice. **Household notes**
  (`HouseholdNotes.tsx`) are things that are always true ("we pay every card in full on its due
  date", "my sister lives in Italy"): every report reads them and follows them over its defaults.
  They're stored as Log entries of the `household` kind, kept off the Log's timeline. Math in
  `src/lib/plans.ts`. The tab bar is Month, Insights, Plans, Review and More; the net-worth line at
  the top of Insights, and More, link to Accounts.
- **Review** (tab): the **weekly optimization report** and the **monthly strategy report**. For now
  Claude writes them in the coding chat, so there's no API cost: **Download weekly data** (or
  monthly) saves a facts bundle the server computes (`src/lib/reportFacts.ts`: the week or last
  whole month, budgets per person and joint, unusual and recurring charges, what's due soon, goals,
  promos, net worth, the Log and notes, and the last report's steps with your decisions), plus the
  raw material to reason from: the **ledger** (every transaction of the 13 months, with its note,
  card and category), each credit card's payments, interest, fees and likely minimum
  (`src/lib/cards.ts`, also shown on Accounts), and the household notes. Put it in
  the git-ignored `private/` folder and ask Claude to write the report, following
  `docs/reports/`. **Upload a report** sends back `{report, facts}`: the server checks its shape,
  that its kind matches, and every number in its text against the facts (cents also as dollars,
  shares as percents, small counts allowed). Numbers it can't find are listed on the report rather
  than trusted; a total added up from ledger charges names them (`workings`) and is added up too.
  The facts aren't stored. Each step can be marked **We did this** or **Not now**, with an optional
  reason (which can also be saved as a household note), and the next report follows up. A report
  can ask about single charges it couldn't explain (**Charges to explain**): each is quoted and
  opens in the edit sheet, and reads as answered once its note or category changes. **Download
  data to update it** rebuilds the facts as of the report's day (`asOf`), and uploading a report
  for the same kind and days replaces the earlier one, keeping the decisions on steps it still has.
  Reports never give investment advice. Up to 500 are kept; deleting asks twice.
- **Accounts added by hand** (Accounts > Added by hand): loans and accounts Plaid can't reach,
  like a student loan servicer (Edfinancial). Name, kind (student loan, mortgage, car loan, other
  loan, credit card, cash or savings, investment), balance, and for debts the interest rate, monthly
  payment and due day; whose it is, like any account. They count in net worth, follow the person
  switcher and appear in summaries. No bank syncs them (their itemId is `manual`, so neither a sync
  nor removing a bank touches them, and the server refuses to edit a bank's account through this
  form). **Update balance** retypes it; after 30 days the balance date turns into a reminder. A
  credit card added by hand can **Import transactions** from its own export (Apple Card's CSV,
  which Plaid can't reach; `src/lib/cardImport.ts`, `card-import` in the edit API). Each row's id
  is an HMAC of the card, day, amount, description and its count among identical rows, so
  importing overlapping months again only adds what's new and keeps notes and categories. Rules
  apply to new rows. The card then shows its activity like a linked one, its transactions count
  in budgets, Insights and reports, and deleting the card deletes them.
- **People (Alex · Sam · Combined):** enter both names in More > People, then choose whose
  each account is on Accounts (either name, or Joint). A switcher above every screen then shows one
  person's own accounts and their transactions, or everything. On More, Banks lists only the banks
  holding that person's accounts; More says the rest of the page is shared. Joint accounts, and accounts with no
  owner yet, show in Combined only, so the two people's views never count the same money twice.
  **Budgets are per person:** Alex's, Sam's and a joint one (for shared accounts). A person's
  Month shows their own limits against spending on their own accounts; Combined adds them up
  (every dollar budgeted once) against all spending, and each line says whose limits make it up.
  The joint limits count, and are changed in Combined, only while an account is marked joint (or
  before the names are set): without a joint account there's no joint spending to budget.
  Limits set before per-person budgets became the joint budget (same records, no migration).
  in settings, never in code.
- **Monthly summary:** "Monthly summary to print" on the Month screen opens `/summary/YYYY-MM`:
  income, spending and what's left as a sentence, the budget table, top 5 merchants, recurring
  and unusual charges for that month, and balances. It waits for the month plus the 12 before it,
  so recurring and unusual charges have history. On screen the US Letter page is shrunk to fit
  (a phone shows the whole page); "Print or save as PDF" opens the browser's print dialog, which
  prints it light, at full size, without the app's navigation. Balances are as of today (Plaid
  doesn't give past balances). Built from `src/lib/summary.ts`; no AI.
- **Your data (More):** "Download encrypted backup" and "Export as JSON". More nudges for a
  backup when there has never been one or the last is 30 or more days old.
- **Freshness:** Month, Transactions and Accounts show "Updated … ago" with a Refresh button that
  waits for the sync and says what changed. Opening the app syncs quietly when the newest sync is
  over an hour old, as a safety net for missed webhooks. A bank that needs reconnecting is named
  at the top of each screen.

### API endpoints

| Endpoint                                                                                                                         | Who calls it                        | Guard                                                          |
| -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| `GET /api/auth/session`, `POST /api/auth/{login,logout,logout-all}`                                                              | the app                             | origin on writes; rate-limited login                           |
| `POST /api/plaid-link/{create,update,exchange,reconnected,remove}`                                                               | the app                             | session + origin                                               |
| `POST /api/sync` (Refresh)                                                                                                       | the app                             | session + origin, once per 2 minutes; waits and reports counts |
| `GET /api/data?months=YYYY-MM,…`                                                                                                 | the app                             | session; up to 13 months (default: this and last)              |
| `POST /api/edit/{txn,account,rule-create,rule-delete,rule-move,budget,category-create,category-rename,category-delete,settings}` | the app                             | session + origin; every body validated                         |
| `GET /api/download/{export,backup}`                                                                                              | the app (More > Your data)          | session; streamed downloads                                    |
| `GET /api/download/report-facts?kind=weekly\|monthly[&asOf=day]`, `POST /api/edit/{report-save,report-decision,report-delete}`   | the app (Review)                    | session (+ origin on writes); uploads up to 4 MB, validated    |
| `POST /api/plaid-link/sandbox`                                                                                                   | the app (More > Sandbox test tools) | session + origin; 404 unless `PLAID_ENV` is `sandbox`          |
| `POST /api/plaid-webhook`                                                                                                        | Plaid                               | verified signature (see Security model)                        |
| `GET /api/cron-sync`                                                                                                             | Vercel cron, 08:00 UTC daily        | `Authorization: Bearer <CRON_SECRET>`                          |

Access tokens and Plaid ids never leave the server: the app sees only link tokens and our opaque
record ids, and tests scan every Link response for anything token-shaped. Removing a bank asks
Plaid to remove it first and keeps everything here if that fails, so it can be retried.

**Link banks from production, not a preview.** A bank's webhook URL is the deployment it was
linked from, and previews sit behind Vercel's login, so Plaid's webhooks for a preview-linked bank
never arrive. It still syncs on Refresh and, once linked in production, on the nightly cron.

### Testing with Plaid Sandbox

While `PLAID_ENV` is `sandbox`, More shows **Sandbox test tools** for each linked test bank: send a
new-transactions or new-accounts webhook, or make the bank need sign-in again (then it syncs, so
the Reconnect banner appears). The server refuses these actions outside Sandbox, and the panel is
hidden there. Link test banks with Plaid's published Sandbox login (`user_good` / `pass_good`);
`user_transactions_dynamic` gives a bank whose transactions change between syncs. Do this in
production, where Plaid's webhooks can arrive, and remove the test banks afterwards.

### Switching to real banks (Plaid Production)

The live app links real banks through Plaid's free **Trial plan**: $0, Transactions included, up to
a fixed number of bank connections. Plaid's docs say 10, but this account's Dashboard home page
shows **20** (10 used on 2026-11-23); the Dashboard is the source of truth. Removing a connection
doesn't give its slot back, so use **Reconnect** when a bank needs attention, never remove and
link again. Past the limit, the plan for individuals is
Pay-as-you-go: no minimum, billed per connected bank per month (not prorated), with prices shown
only in the Plaid Dashboard. Don't submit a Production application while on the Trial.

1. Check a backup (`npm run restore:check <file>`) and remove every Sandbox test bank (More > Banks).
2. Run `npm run setup-env:plaid-production`. It writes only `PLAID_SECRET` (the Production secret,
   hidden) and `PLAID_ENV=production`, only to Vercel Production. Dev and previews stay on Sandbox,
   so testing never uses up a slot.
3. Redeploy production. Link banks one at a time from the live site, in a real browser: big banks
   (Chase, Wells Fargo, Marcus, …) sign you in on their own site, which in-app browsers (a link
   opened from Mail or another app) often block.

**Linking from a phone.** Without a return address, Link opens the bank's sign-in in a pop-up,
which works on a computer but often fails on phones. To let the bank send you back instead:

1. In the Plaid Dashboard, add `https://<your-app>.vercel.app/oauth-return` to **Allowed
   redirect URIs** (Plaid rejects every link token that names an unregistered one).
2. Set `PLAID_REDIRECT_URI` to that address in Vercel Production, and redeploy.

Link then sends you to the bank and back to `/oauth-return`, which reopens Link with the same
session (kept in this browser for 30 minutes) and finishes the connection. An unset, foreign or
malformed `PLAID_REDIRECT_URI` is ignored, leaving the pop-up behaviour.

`npm run setup-env:plaid-sandbox` switches back. Removing a bank follows its environment: a Sandbox
test bank left behind after the switch is deleted here without asking Plaid (Production Plaid has
never heard of it), while a real bank can only be removed with the app on Production, so Plaid
never keeps counting a connection the app has forgotten.

### What starts a sync

- Plaid's webhooks: `SYNC_UPDATES_AVAILABLE`, and also the older `INITIAL_UPDATE`,
  `HISTORICAL_UPDATE`, `DEFAULT_UPDATE` and `TRANSACTIONS_REMOVED` (Plaid can announce the full
  history after the first sync without sending `SYNC_UPDATES_AVAILABLE`).
- Linking or reconnecting a bank, the Refresh button, and the nightly sync at 08:00 UTC.

### How a bank sync works

1. Take that bank's lock. If another sync holds it, skip: the running sync covers it. The lock
   expires after 5 minutes, longer than a function can run (300 s), so two syncs never overlap
   (the plan said 2 minutes; 5 rules out overlap entirely).
2. Fetch every `/transactions/sync` page before writing anything. If Plaid reports that data
   changed mid-way, start again from the saved cursor (up to 3 times).
3. Write the changes. Saves replace by id. A transaction you edited keeps your category, split
   and notes when Plaid changes it, and your edits move from a pending charge to the posted one
   that replaces it. Rules apply only to transactions the app hasn't seen before.
4. Refresh balances with `/accounts/get`. Your hide setting stays; an account the bank no longer
   reports is marked closed, not deleted.
5. Save the new cursor last. If a run dies before this, the next run repeats the same writes and
   ends in the same state.

A Plaid error that needs you (for example `ITEM_LOGIN_REQUIRED`) marks the bank "Reconnect";
other Plaid errors mark it as failed until the next successful sync. One malformed transaction is
skipped (counted in the log, never its content) rather than blocking the bank.

### Security model

- **One household login.** The password is a bcrypt hash in an env var. bcrypt runs on every
  attempt and the username is compared in constant time, so timing reveals nothing.
- **Login rate limit:** 5 failures per IP and 20 failures overall per 15 minutes. Each attempt
  reserves a slot atomically before bcrypt runs (successes give it back), so parallel requests
  can't slip past. The IP comes from Vercel's `x-real-ip` only and is stored as an HMAC. Failure
  and rate-limit log lines carry `ipKnown` (never the address); on a deployment it should always be
  `true`, and `false` means every visitor shares one bucket. The overall limit means a burst of
  wrong passwords from several addresses can lock everyone out for 15 minutes; that trade-off caps
  total guessing.
- **Session:** HS256 JWT in a `__Host-session` cookie (HttpOnly, Secure, SameSite=Strict, 30 days).
  "Log out everywhere" bumps a stored epoch, which invalidates every existing token.
- **Writes** must carry our own `Origin` header and a JSON body under 16 KB that passes its Zod
  schema. Errors never echo input.
- **At rest:** only `_id`, `kind`, key version, `month` and `updatedAt` are plaintext. A ciphertext
  copied onto another record fails to decrypt.
- **Logs** are JSON, never contain secrets or payloads, and strip control characters.
- **Allowed origins** for writes: `PUBLIC_BASE_URL` plus the hostnames Vercel itself sets for the
  deployment (`VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL`). A lookalike such
  as `https://app.vercel.app.evil.example` is rejected.
- **Headers** (`vercel.json`): a CSP, HSTS, `nosniff`, `X-Frame-Options: DENY`, `no-referrer` and a
  Permissions-Policy. A test pins the CSP so it can't loosen silently.
  - Scripts load only from our origin and Plaid's one Link script. No `'unsafe-inline'` or
    `'unsafe-eval'`. Plaid's guide lists `'unsafe-inline'` for scripts; we verify on the first
    deploy that Link works without it before accepting any exception.
  - **Documented exception:** `style-src` allows `'unsafe-inline'`, because Plaid Link and the app's own bars (React `style` widths)
    set inline styles. Inline styles can't run code; the script policy stays strict.
  - `Cross-Origin-Opener-Policy: same-origin-allow-popups` so bank OAuth popups from Link work.
- **Plaid webhooks** are the one unauthenticated route, and act only after verification: the
  `Plaid-Verification` JWT must be ES256 (never `none` or HMAC), signed by a Plaid key fetched by
  key id (cached a day, refetched for an unknown id, rejected once Plaid marks it expired), issued
  within 5 minutes, and its `request_body_sha256` must match the raw body in constant time.
  Payloads are never logged. Syncing happens after the reply (`waitUntil`), since Plaid waits only
  10 seconds.
- **The nightly cron** needs Vercel's `Authorization: Bearer <CRON_SECRET>`, compared in constant
  time.
- **Install scripts are skipped** (`npm ci --ignore-scripts` in CI and on Vercel). No dependency
  needs one; esbuild's is explicitly denied in `package.json` (`allowScripts`).

## Prerequisites

- Node 22. **22.22.2 or newer is recommended**; Vercel and CI use the latest 22.x.
- npm. See Troubleshooting if `npm install` fails with an `edgesOut` error.

## Setup

```sh
npm ci --ignore-scripts
npm run dev
```

### Cloud accounts (one time, done by you)

Never paste keys, passwords or connection strings into chat or any file in this repo.

1. **GitHub:** create an empty **private** repository.
2. **Vercel:** sign up for the Hobby plan, then in this folder run `vercel login` and `vercel link`.
3. **MongoDB Atlas:** create two projects, `finance-dev` and `finance-prod`. In each:
   - create a **Free** cluster on AWS, region **us-east-1 (N. Virginia)**;
   - under Database Access, add user `finance-app` with an autogenerated password and the built-in
     role **readWrite** on database **`finance`** only (not "read and write to any database");
   - under Network Access, allow `0.0.0.0/0` (Vercel Hobby has no fixed IPs; see Security model);
   - copy the `mongodb+srv://` connection string for the setup script.
4. **Plaid:** create a Dashboard account and copy the **Sandbox** `client_id` and secret. Do not
   submit a Production application yet (it makes the team ineligible for Plaid's free Trial plan).

### Environment variables (run it yourself, in your own terminal)

```sh
npm run setup-env -- --group=dev
npm run setup-env -- --group=production
```

In PowerShell, use `npm.cmd` for these two (see Troubleshooting), or run `npm run setup-env` and
answer its question about which environment.

The script:

- generates the encryption keys, session secret and cron secret;
- asks for the household username and password (hidden; stored only as a bcrypt hash), the Atlas
  connection string (hidden; it shows the cluster host so you can confirm dev vs prod), and the
  Plaid Sandbox keys (hidden);
- sends each value to `vercel env add` on stdin, never as a command-line argument;
- never overwrites existing `DATA_KEY_V1` or `ID_HMAC_KEY` (that would make stored data unreadable),
  and asks before replacing anything you typed before;
- offers to show new encryption keys **before** writing anything, so a failed write can never leave keys nobody has saved; stops if a generated secret exists in only some targets.

`--group=dev` writes to Vercel's Development (readable, for `vercel dev`) and Preview (sensitive)
environments, pointing at `finance-dev`. `--group=production` writes to Production (sensitive),
pointing at `finance-prod`. Add `--rotate-session-secrets` to replace `SESSION_SECRET` (signs
everyone out) and `CRON_SECRET`.

## Scripts

| Script                               | What it does                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `npm run dev`                        | Start the Vite dev server                                                         |
| `npm run check`                      | Typecheck, lint, format check, tests and build                                    |
| `npm run typecheck`                  | TypeScript for the browser app and the server side                                |
| `npm run lint`                       | ESLint with type-aware and accessibility rules                                    |
| `npm test`                           | Vitest, once                                                                      |
| `npm run format`                     | Prettier, writing changes                                                         |
| `npm run setup-env`                  | Set Vercel env vars interactively (see Setup)                                     |
| `npm run setup-env:plaid-production` | Switch the live app to Plaid Production (see Switching to real banks)             |
| `npm run setup-env:plaid-sandbox`    | Switch the live app back to Plaid Sandbox                                         |
| `npm run setup-env:shares`           | Set the Tiingo token and the SEC contact for Shares (production only)             |
| `npm run restore:check <file>`       | Verify an encrypted backup and your keys; writes nothing (see Backup and restore) |
| `npm run restore <file>`             | Restore an encrypted backup into an empty database (see Backup and restore)       |
| `MOCK_API=1 npx vite`                | Dev server with sample data on `/api/*` (no cloud needed; never in a build)       |
| `node scripts/stamp.mjs`             | Print the README "Last updated" stamp in Eastern time                             |

## Environment variables

Real values live only in Vercel env vars. [.env.example](.env.example) lists the names. None use the
`VITE_` prefix, so none can end up in the browser bundle.

| Name                      | Purpose                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOUSEHOLD_USERNAME`      | The household login name                                                                                                                                             |
| `HOUSEHOLD_PASSWORD_HASH` | bcrypt hash of the household password                                                                                                                                |
| `SESSION_SECRET`          | Signs the session cookie                                                                                                                                             |
| `DATA_KEY_V1`             | Encrypts records (32 bytes, base64). Rotatable.                                                                                                                      |
| `ID_HMAC_KEY`             | Turns Plaid ids into record ids. Never rotated.                                                                                                                      |
| `MONGODB_URI`             | Atlas connection string                                                                                                                                              |
| `MONGODB_DB`              | Database name (`finance`)                                                                                                                                            |
| `PLAID_CLIENT_ID`         | Plaid client id                                                                                                                                                      |
| `PLAID_SECRET`            | Plaid secret for the current `PLAID_ENV`                                                                                                                             |
| `PLAID_ENV`               | `sandbox` unless explicitly switched to `production`                                                                                                                 |
| `PLAID_REDIRECT_URI`      | Optional. `https://<app>/oauth-return`, once it is on Plaid's Allowed redirect URIs; lets banks' own sign-in return to the app on phones (see Linking from a phone). |
| `PUBLIC_BASE_URL`         | Optional. Canonical app URL (webhook URL, allowed origin). Defaults to Vercel's production domain in Production and the branch URL in Preview.                       |
| `CRON_SECRET`             | Vercel sends it to the nightly sync; the endpoint checks it                                                                                                          |
| `TIINGO_API_KEY`          | Optional. Tiingo token for Shares prices (free Starter plan). Server only; sent in a header, never logged.                                                           |
| `SEC_CONTACT_EMAIL`       | Optional. The contact the SEC asks automated clients to send, for Shares price-to-earnings. Sent only to the SEC.                                                    |

Vercel also sets `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL` and
`VERCEL_PROJECT_PRODUCTION_URL` on every deployment; the app reads them to know its own origins.

**Keep `DATA_KEY_V1` and `ID_HMAC_KEY` in your password manager.** Without them, the database and
any backup cannot be read.

**Optional, for tests only:** set `MONGODB_TEST_URI` to a disposable MongoDB to run the storage
and rate-limit contract tests against it locally. Each run creates and drops its own `test_*`
database. CI always runs them (see below).

## Backup and restore

The free Atlas tier keeps no backups, so **your downloads are the only copy.** More shows a
reminder once the last backup is 30 days old.

- **Encrypted backup** (More > Your data > Download encrypted backup):
  `household-finance-backup-YYYY-MM-DD.jsonl`, every record exactly as stored, still encrypted. One
  JSON object per line: a header, the records (banks first, transactions last, so a sync running
  during the download can't leave the restored copy with a cursor ahead of its transactions) and a
  manifest with record counts and a SHA-256 of everything before it. Safe to keep in a private
  drive; it's useless without `DATA_KEY_V1` (plus any later `DATA_KEY_Vn`) and `ID_HMAC_KEY`.
- **JSON export** (Export as JSON): `household-finance-export-YYYY-MM-DD.json`, everything
  decrypted and readable (banks, accounts, rules, budgets, categories, transactions; amounts in
  cents, money in positive). It leaves out bank access tokens, sync cursors and Plaid's ids, and it
  can't be restored. Treat it as private: it is your financial history in plain text.
- Both stream from the server, so they keep working as your history grows past Vercel's 4.5 MB
  response limit. A download that fails part-way shows an error instead of saving a short file.

**Check a backup** (a restore drill; writes nothing):

```powershell
npm run restore:check "$HOME\Downloads\household-finance-backup-2026-11-23.jsonl"
```

It checks the checksum and counts, then asks for `DATA_KEY_V1` and `ID_HMAC_KEY` with hidden
typing (or reads them from the environment) and confirms every record decrypts and is valid. A
wrong `ID_HMAC_KEY` is caught too: it would make the next sync duplicate everything.

Use the production `DATA_KEY_V1` and `ID_HMAC_KEY` for a backup downloaded from the live site.
It never asks for a connection string; if it does, press Ctrl+C: you are in a real restore.

**Restore** into a new, empty database:

```powershell
npm run restore "$HOME\Downloads\household-finance-backup-2026-11-23.jsonl"
```

It also asks for
the connection string (hidden) and database name, refuses a database that already has data, makes
you type the database name to continue, then reads every record back and decrypts it again.
Afterwards point `MONGODB_URI` and `MONGODB_DB` at it with `npm run setup-env`, keeping the same
`DATA_KEY_V1` and `ID_HMAC_KEY`. Login counters and sync locks aren't backed up; they rebuild
themselves.

## CI

`.github/workflows/check.yml` runs on every push and pull request (Dependabot's branches on the
pull request only), as one job: Actions bills each job rounded up to a whole minute, and the
account's private repos share 2,000 free minutes a month.

The job runs:

- `npm run check`, `npm audit` (any severity fails) and `npm audit signatures`
- the storage and rate-limit contract tests against a throwaway MongoDB 7.0 service container
  (image pinned by digest; MongoDB 8.x won't start on the runner's Linux 6.19+ kernel, see
  SERVER-121912). `REQUIRE_MONGO_TESTS=1` makes the run fail rather than skip them.
- a gitleaks secret scan over the full history, with a checksum-verified binary
- actionlint over the workflows

`.github/workflows/panel.yml` runs the panel script's Python tests, only when `scripts/` or the
shared fixtures (`src/lib/*.fixture.json`) change.

Actions are pinned to commit SHAs with read-only permissions. Dependabot proposes npm and Actions
updates weekly, after a 7-day cooldown, with lockstep packages grouped. Dependabot security alerts
and automatic security-fix PRs are switched on for the repository, so a newly published advisory
shows up without waiting for the next push. (GitHub's secret scanning isn't available on a free
private repo; the gitleaks step covers it.)

`main` has no branch protection: GitHub only offers rulesets and protected branches on private
repositories with GitHub Pro. CI reports failures after a push rather than blocking it, so run
`npm run check` before every commit.

**Every push to `main` deploys to production** (Vercel's Git integration, kept on purpose).
Vercel doesn't wait for CI, so a push is a release: commit only after `npm run check` passes, and
use a branch (it gets a preview deployment) for anything not ready to go live.

## Troubleshooting

- **In PowerShell, options after `npm run <script> --` never reach the script.** PowerShell's
  `npm` wrapper swallows the `--`, so npm keeps the options for itself. Use `npm.cmd run ...`, or
  a script with the option built in (`npm run restore:check <file>`).
- **`npm install` fails with `Cannot read properties of null (reading 'edgesOut')`.** This is an
  npm 10 installer bug when it resolves certain peer dependencies. `npm ci` from the lockfile works.
  To add or change dependencies, run the install with npm 11:
  `npx -y npm@11.21.2 install <package>@<exact-version>`.
- **Tests fail to start with `Cannot read properties of undefined (reading 'bind')` in `undici`.**
  A newer `jsdom` needs Node 22.22.2+. The project pins `jsdom` 29 so tests run on older Node 22;
  updating Node fixes it permanently.
- **Vercel build log shows `Cannot find name 'Buffer'` or `'process'`.** Vercel type-checked a
  function with the browser tsconfig. `api/tsconfig.json` must exist and extend
  `../tsconfig.api.json`.
- **Vercel build log shows `Property 'response' does not exist on type 'ParseResult<…>'`.**
  Vercel's own type check runs without `strictNullChecks` (it ignores our strict settings), so it
  can't narrow `if (!result.ok)`. Check results with the type guards instead:
  `if (failed(body)) return body.response;` (`http.ts`) and `rejected(verified)`
  (`webhookVerify.ts`). They narrow in both modes, and the build log stays at 0 errors.
- **`vercel curl /` in Git Bash requests `/C:/Program Files/Git/`.** Git Bash rewrites paths that
  start with `/`. Run `export MSYS_NO_PATHCONV=1` first, or use PowerShell.
- **Vercel shows a deployment as "Blocked": the commit author has no permission.** Vercel checks
  the latest commit's author email. This repo commits with the GitHub no-reply address
  (`git config --local user.email`); a different email on the newest commit blocks the deploy.

## Known limitations

- Vercel Hobby keeps runtime logs for about an hour, so read them soon after whatever you are
  checking (`vercel logs -e production --since 30m`). Older entries are gone.
- Single household login; no separate users.
- USD only. Accounts in other currencies are flagged, not converted.
- `main` is not branch-protected (needs GitHub Pro for a private repository); see CI.
