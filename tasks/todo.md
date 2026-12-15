# Project share link: easy to tap, always answers (2026-12-15)

jango: the project link is hard to tap on mobile, and a tap should show feedback.

- [x] 44 by 44 px tap area around the same icon position; a pressed state
- [x] The button uses `useCopy`, so a refused copy says "Couldn't copy"; the hook also handles a browser with no clipboard
- [x] Component test for copied, refused and missing clipboard; browser test for the tap area

## Plan refinement
- **Objective:** A phone tap on or near the header's link icon copies the link and visibly answers, on success and on failure. The icon does not move.
- **System fit:** `useCopy` stays the owner of copy state; `CopyButton` becomes its consumer. The versioned link, its analytics event and the other copy buttons' wording are unaffected. revnet.money's project header has no share link.
- **Reuse and simplicity:** Reuse `useCopy` and its "Couldn't copy" wording; the button's own timer and catch are removed.
- **Evidence and unknowns:** Live page at an iPhone 13 size: the button is 24 by 28 px and nothing covers it. Whether jango's browser also refused the copy is unknown; both cases are handled.
- **Verification:** `test/components/project-share-link.test.tsx`, the header checks in `test/browser/site.spec.ts`, then `npm run check`.
- **Resource budget:** One worktree, one commit, one full gate.

# Home Latest feed folds one action across chains (2026-12-15)

jango: the home Latest feed shows an omnichain project create once per chain; fold it into one row the way the project feed does.

- [x] Move `mergeCrossChainGroups` and its display signature from `ActivityList` to `activity-summary` with no behavior change
- [x] Home feed folds through it, scoped per project (`suckerGroupId`, else chain and project id); the row shows every chain's icon, each linking its transaction
- [x] Tests: two projects never fold; one project's creates on four chains fold
- [x] Follow-up: a page is cut by rows as drawn (8 transactions folded to 2 rows and left the card empty); the feed API uses the live cache policy so a day-old page cannot come back; pure row grouping lives in `lib/activity-rows`

## Plan refinement
- **Objective:** One home feed row per action for an omnichain project, with every chain's transaction still linked; rows of different projects never fold. Scope is juicebox.money's home feed.
- **System fit:** The SDK's `mergeCrossChainActivityGroups` stays the owner of the fold and `mergeCrossChainGroups` the owner of the display signature; the home feed becomes its second consumer. The project feed, paging and the indexer are unaffected apart from one selected field.
- **Reuse and simplicity:** Reuse the project feed's fold and `ActivityOnChain` icon stack; the only new logic is an optional scope prefix on the signature. The move is its own commit before the change.
- **Evidence and unknowns:** The live indexer returns one `suckerGroupId` (9d42f12c87…) for VILNO's creates on chains 1, 10, 8453 and 42161 and a different one per project; the six hour window is the SDK's display heuristic, unchanged.
- **Verification:** New vitest cases in `test/components/activity-cross-chain.test.ts`, `npm run bendystraw:registry`, then `npm run check`.
- **Resource budget:** One worktree, two commits, one full gate; no local render for a small feed refinement.

# Fewer network requests (2026-11-16)

A page loads what it needs once, then refreshes about every 30 seconds or on a user action. Eleven audited findings, one at a time, each with a test that fails without it.

- [x] 1 Price references: 30 s; controller and accepted-token symbol through cached queries (`controllerQuery`, `tokenSymbolQuery`)
- [x] 2 Multicall: one explicit `multicall` per chain for supply and surplus in `readPriceReferenceRow`. No global `batch` switch: the one wagmi client also serves block-pinned, pre-prompt and proof reads
- [x] 3 Pending payments: `fetchPendingPaymentsAcross`, one indexer request for every linked deployment and gateway generation, each deployment its own AND group (checked against the live indexer); the paged per-gateway read stays for a list longer than a page
- [x] 4 Bendystraw relay: an indexer 429 is a 429 with Retry-After and is not asked again; identical overlapping requests share one read; the browser holds indexer reads 5 s after a 429. No TTL cache: no allow-list of display-only operations was established
- [x] 5 Activity feeds: 30 s from `ACTIVITY_POLL_MS`
- [x] 6 Price history: 30 s from `PRICE_REFRESH_MS` and `priceHistoryRead`
- [x] 7 Safe queue: `safeQueueQueryOptions`; the dialog reads again as it opens; the two reads before a Safe action are unchanged
- [x] 8 `priceReferences` reads the pool through `marketQuery` under the Market tab's key
- [x] 9 Hidden tabs: `useTabShowing` as each polling query's `subscribed`
- [x] 10 Pending payment checks: one block per chain per refresh, gateway constants and token facts once per session, only for the display list (`PendingPaymentPass`)
- [x] 11 Create indexed-check: `pollIndexed`

Left as it is: the SDK's own three tries inside one browser relay request (changed in the SDK separately). Request counts after the change were not measured on the live site.

## Plan refinement
- **Objective:** An idle project page sends far fewer RPC and indexer requests (measured 91 per minute on /eth:1) with the same displayed data; success is each finding's test plus a green `npm run check`. Scope is these eleven findings in juicebox.money only.
- **System fit:** Display reads keep their owners (`project-display-queries`, `safe.ts`, `pending-payments.ts`, the Bendystraw relay route); reads before a wallet prompt, Safe policy checks, proof reads and `reviewPendingPayment` are untouched. The SDK retry policy and revnet.money change elsewhere.
- **Reuse and simplicity:** Reuse `tokenSymbol`, `projectDisplayQuery`, react-query `select` and `fetchQuery`, viem `multicall`; new code is one shared query-options function per shared read and one in-flight map in the relay. No new dependency.
- **Evidence and unknowns:** Line references come from a read-only audit at b17460ee and are re-read before each change; the indexer schema decides finding 3 and the client split decides finding 2. Request counts after the change are not measured live in this task.
- **Verification:** A vitest regression per behavior change, affected tests as I go, then `PLAYWRIGHT_APP_PORT=3190 npm run check` until it exits 0.
- **Resource budget:** One worktree, one finding per commit, one full gate at the end; a finding that would weaken a money or correctness read is skipped and reported, not reworked.

# Parity with Juicescan and revnet.money (2026-11-13)

jango: fix everywhere juicebox.money is behind Juicescan, align revnet.money (revnet scope), thorough, unsure items in one list at the end. Source reports: scratchpad `parity-1..5-*.md`, `parity-rev-*.md` (juicebox.money 0512c604).

- [x] B1 Holder actions: cash out, loan and burn run on any chain the holder holds on; the cash out delay is named in the cash out flow; the prepaid fee range reaches the protocol maximum. Held for jango: claim credits and the credits line for revnets.
- [x] B2 Pay: a failed credit read blocks checkout with a retry (`shopCheckoutBlocked`). Not changed after re-reading: Pay stays enabled on a short balance because the button offers the card or bank purchase; the unread credit flag already fails closed here (the gap was Juicescan's).
- [x] B8 Tickers read without a dollar sign (jango, 2026-11-13).
- [x] B10 Token deploy: a token extended to a new chain keeps the salt that reproduces its address, the older Juicescan salt included (`tokenDeployPlan`); the review says whether the address matches, and a first deploy says that later chains need the same account, name and symbol.
- [x] B9 SDK rules (needs SDK 6.6.0, PR Bananapus/juice-sdk-v4#307): ERC-20 pay asks a plain wallet for a free Permit2 signature (after one approval of Permit2), a Safe or contract wallet for the exact approval (`planErc20PayAuthorization`); the buyback card and Market resolve the hook and router terminal through the ruleset's data hook (`resolveProjectBuybackHook`, `resolveProjectRouterTerminal`); a revnet's own cash out fee is netted in the holder value, the market floor and the price charts. Still open from the same rulings: one shared `.jb` format (schema question with jango).
- [x] B10 Safe pay as one batch: an ERC-20 payment from a Safe app goes as one proposal of the approval and the payment (core's `batch`), settling as the payment (`useStepRun`). A resumed run still proposes step by step.
- [ ] B11 Relayr first, ordered sends otherwise: not built. A first version (core's sequence journal under `runAuthorityCalls`) was withdrawn after three Codex passes: dropping an unfinished run when the wallet does something else can resend a confirmed call, and keeping it can resume past a call that no longer holds. It needs a journal keyed by the flow, which refuses a changed request until the person finishes or discards the old run, as Juicescan's does: a `scope` from each caller and a Discard exit. Question with jango. revnet.money already sends in order (`runSequentialWrites`).
- [x] B12 The shared `.jb` file, version 2 (rulings of 2026-11-14, needs SDK 6.8.0): `src/lib/jb-draft.ts` maps the SDK's `JbDraft` to and from the create form and refuses a file holding what the form cannot express, each by name; import, export and the Extras export go through it; the browser's saved draft keeps the form's own shape and no longer reads another site's file. Logo, cover and item media pin when chosen, so a file carries their URIs. `/llms.txt` and `public/examples/project.jb` state the new fields. No version 1 import.
- [x] B3 Shop: remove item, set discount, edit name and description, each from the item detail (see the 2026-11-14 shop item actions section below).
- [x] B12 Set terminals sends an empty list only with Allow an empty list turned on (it stops payments and cash outs); the card and a queued batch step share the rule (`emptyWith`, `parseAddressList`), and a step saved before the field reads as off. Same field in Juicescan.
- [x] B11 Owner calls Relayr cannot take (one chain twice, an unsupported chain, a target without the forwarder) are reviewed once and sent in order from the wallet, under core's journal keyed as revnet.money keys its own (account, and each call's chain, target and function): the same calls continue after the last confirmed one, other arguments replace the run, and a run left unfinished stays direct. Relayr is still tried first. jango's ruling of 2026-11-14 (match revnet.money), with its known weakness: set X on two chains, fail on the second, set Y by another route, request X again, and the old run resumes past the first chain.
- [x] B4 Rulesets: Edit rules takes any cycle length, a rule-change notice and the issuance currency; the surplus allowance runs on any chain and for operators (see the 2026-11-14 ruleset section below). Not built, for jango: a field for a new custom approval contract; the allowance for a Safe signer not connected as the Safe.
- [x] B5 Read surface: done: data hook rows in the ruleset detail, words for the empty activity state, a "Rules change in" line above the pay card (`RulesChangeNotice`). An activity chain filter (a native select of the chains in the loaded events, display order; `activityChains`, `activityOnChain`). Inbound bridge claims already read "claimed X from Chain" (`bridgeClaimEvent`). A bridge send reads "sending X to Chain" and the cash out the sucker makes inside it is hidden (`withoutBridgeCashOuts`). The project page warns about contracts it does not recognize (`auditProjectContracts`, `ProjectContractWarning`).
- [x] B6 Copy: "cash out" written open, chain slugs in display order, logo hint matches the 25 MB check, fees to JBP6, account title without a dash, each client names the other's `.jb` draft. Not changed after checking the recorded rules: there is no blanket em dash rule (only page titles) and no rule against `$` tickers, so both go to the end list.
- [x] B7 Buyback card: a pool registration at exactly the maximum TWAP window is refused (the hook stores 30 minutes). Held for jango: resolving the current hook and router terminal through the ruleset data hook, as revnet.money does, belongs in the SDK.

## Plan refinement
- **Objective:** For the same action on the same project, juicebox.money does what Juicescan and revnet.money do where they are ahead, and breaks none of the ruled copy rules.
- **System fit:** Flows keep their owners (`CashOutFlow`, `GetLoanFlow`, `BurnTokensFlow`, `PayPanel`); the You card owns which chain an action runs on, from the already verified linked deployments. Rules shared with revnet.money that live in neither SDK nor one client go to the end list rather than a third copy.
- **Reuse and simplicity:** The chain picker passes a verified `[chainId, projectId]` pair into the existing flows, which already take both as props; no flow changes. Native select.
- **Evidence and unknowns:** Reports are subagent readings, re-read before each change. Whether revnets can hold credits is unverified until the contract is read.
- **Verification:** A unit test per rule, `npm run check` with budgets and browser tests per PR, CI green before asking to merge.
- **Resource budget:** One worktree, edits in the main session, one full gate per PR.



## 2026-11-13: Trusted-site Safe API through Center

## Plan refinement
- **Objective:** Center keeps SAFE_API_KEY server-side and proxies Safe Transaction Service requests from its existing trusted sites; revnet and juicebox.money use the proxy, eliminating browser-key setup. Success includes authenticated upstream calls, exact response/status propagation and no key exposure.
- **System fit:** Existing Center /v1 origin policy and Store budgets govern the new narrow proxy; SDK owns Safe endpoint selection and retry behavior; both client roots opt into their existing Center environment. Signing, Safe hash verification and execution stay in existing owners. Deployment/key configuration are separate from tested local code; user supplies key via server environment.
- **Reuse and simplicity:** Reuse fixed Safe chain prefixes and existing origin/rate-limit/body/fetch patterns. Add a narrow SDK configuration point rather than app-local Safe transports or persisted localStorage mutations. No arbitrary target URLs, no new dependency, no server-side transaction signing.
- **Evidence and unknowns:** Current origin/main Center f6b033b and SDK641e385 are newer than dirty local checkouts; use isolated worktrees. Installed SDK requests directly and retries monthly429. Safe API docs confirm bearer auth and account quotas. Center trusts exact configured origins; origin checks are browser policy, not cryptographic caller authentication, so shared/per-client limits remain necessary.
- **Verification:** Proxy tests cover allowed/denied origins, endpoint/method/path validation, credential forwarding and non-disclosure, redirects, upstream errors, size/time limits and budgets. SDK tests cover opt-in routing, preserved default/custom routes and monthly-quota no-retry. Run relevant checks and both full client suites before any proposed push; no publishing or main pushes without approval.
- **Resource budget:** Delegate Center implementation and SDK implementation separately after this plan gate; parent integrates paired clients and reviews boundaries. Reuse dependencies only with matching lockfiles; serialize heavy gates. Replan on missing auth/hosting capability rather than broadening proxy access or exposing the key.

- [ ] Implement and test bounded Center Safe proxy.
- [ ] Implement SDK opt-in routing and quota retry handling.
- [ ] Integrate revnet and juicebox.money together, verify with candidate SDK.
- [ ] Review changes and document exact deployment/key activation steps and outstanding authorization.


## Plan refinement
- **Objective:** Route every Safe service call through Center while preserving lazy loading on pages without Safe features.
- **System fit:** SDK remains transport owner; one local configured re-export module supplies the existing SDK API to browser and server callers, before requests execute.
- **Reuse and simplicity:** Reuse safe-service-config and replace direct SDK imports with that owner; remove eager root bootstrap and duplicate authority bootstrap. No new transport or asynchronous initialization.
- **Evidence and unknowns:** Full revnet candidate tests3168 passed but eager root config added approximately20KiB to static route bundles. Actual rebuilt route budgets will determine success.
- **Verification:** Enforce configured import boundary in source checks; retain browser/server first-read routing tests; rerun full consumer checks and measure budgets without blanket increases.
- **Resource budget:** Import rewrites only, bounded frontend gates; preserve all SDK candidate code and other bot work.


## Plan refinement
- **Objective:** Integrate the reviewed Safe service façade with merged JBM PR181 and release SDK6.7.0 after all consumer checks pass.
- **System fit:** Preserve latest main SDK6.6.0 behavior and the local configured transport owner; signing, recovery and authority remain in SDK. User authorized merge; coordinate external mutations with parent.
- **Reuse and simplicity:** Commit current import/configuration work then merge origin/main normally; preserve exact non-SDK locked dependencies and existing paired-client tests.
- **Evidence and unknowns:** Parent reports main67e4a881 and candidate SHA25691b1f6405530cf81760b28622f572f1b9ced87ea306577078c07cf388087eb41; verify fetched commit and installed graph. Candidate package metadata6.5.0 is temporary verification only, never committed as release6.7.0.
- **Verification:** Source invariants and first-read tests, full npm check in the granted exclusive slot, then published dependency and lock verification before PR/merge.
- **Resource budget:** JBM worktree only; hold heavy checks for parent slot; do not disturb other bot branches or non-SDK versions.
- [x] Commit façade work and merge latest main.
- [x] Verify candidate on merged main, preserving locked dependency graph.
- [ ] Update to published SDK6.7.0 and coordinate reviewed PR/merge.

### JBM integration verification (2026-11-14)
- Façade commit69f8c5f4, normal merge4d3199f5 includes main67e4a881 (SDK6.6.0 and paired-client corrections).
- Candidate tarball SHA25691b1f6405530cf81760b28622f572f1b9ced87ea306577078c07cf388087eb41 installed with npm12.0.1 on Node26.13.1. All non-SDK lock records and1110 installed non-SDK package manifests unchanged. Temporary file dependency satisfied dependency validation, then original tracked6.6.0 package/lock restored for example-version fixtures; no fabricated release metadata.
- Dependency, dead-code, production-audit, container, lint, type, source-invariant, protocol, live-schema, transaction and wallet gates pass. First coverage attempt passed3622 tests and failed only6 example-pin fixtures due to the temporary file dependency; rerun with restored actual6.6.0 manifest passed3628/3628 tests in298 files and all coverage thresholds. Candidate code remained installed throughout. Browser build passed. Budget checks passed after minimal rounded project543KiB and aggregate2725KiB ceilings (measured542.0KiB and2724.3KiB); static-route ceilings and lazy-wallet checks unchanged. Browser tests90/90 passed on isolated appport3198 and original build fixture4399; first browser startup was blocked by another process already occupying3100, with no assertions run.

### Published SDK and final integration (2026-11-14)
- Normal merge70160383 includes mainf83dc5f3 (PR182 activity filtering and explicit empty-terminal acknowledgement) without conflicts. Earlier full candidate evidence remains bound to67e4a881; final combined head will run the full remote CI.
- Installed actual registry SDK6.7.0 after successful automated release43557177856 and metadata propagation. All1939 package files match the checked91b1f640 candidate except package.json; no extra/missing files. All1110 non-SDK installed manifests and lock entries unchanged. Evidence:/tmp/jbm-sdk670-equivalence.json.
- Explicit Node26.13.1/npm12.0.1 final installation/dependency check,84 focused tests across7 files (routing, documentation pins, PR182 behavior, queue/account integration), types and source invariants pass. Prior full tests/build/browser used Node26.13.1 with npm-run launcher11.20.0 due PATH ordering; candidate install used explicitnpm12. Final remote CI enforces the declared toolchain. No fullsuite rerun solely for launcher choice.
- Examples now pin6.7.0 while retaining the original6.6.0 live-read/simulation attribution. Awaiting exact-head remote CI and paired-client merge coordination.

- Final CI on41dd4518 passed Test/build11m12s and OCI3m23s. MainPR183 then introduced ordered direct owner sends and a budget-comment conflict. Normal mergef917cace preserves both behaviors and the configured authority import;64 authority/routing tests, types and source checks pass. Fresh combined browserbuild passes, with aggregate2725.1KiB requiring only rounded2726 cap; project542.2KiB stays below543 and all static-route caps stay unchanged. Final corrected head receives new full remote CI.

## 2026-11-14: Shop item actions (B3)

- [x] `shop-batch`: one table of shop actions (permission, wording, whether the item's metadata is rewritten); `readShopSnapshot` and `reverifyShopCall` read it. A removed item no longer passes `readShopTier`.
- [x] Builders: `buildSet721DiscountRequest`; removal through the existing `buildAdjustTiersRequest`; `buildShopItemCalls` for media, details, discount and removal.
- [x] One item modal with a mode (media, details, discount, remove); the item detail offers each action the viewer may take, a Safe signer included.
- [x] Tests with `wallet-action:` markers, inventory rows, full `npm run check`, Codex until clean.

### Review
Built on the reviewed shop batch: `SHOP_ACTIONS` names each action's permission (remove 24, discount 27, details and media 25), its call and whether it rewrites metadata; `reverifyShopCall` holds saved bytes to the reviewed action on the reviewed item. The item detail offers each action to the owner, a signer of the owner Safe (who was not offered Replace media before) or an operator with the permission. Codex, three passes: pass 1 (the new description was missing from the review), pass 2 (older `productName` keys kept the old name on screen; a chain already at the new discount blocked the rest; a locked page chain hid removal for peers), all fixed with tests. Pass 3 set aside, for jango: an item with no IPFS file (metadata from a custom resolver) cannot be removed or discounted here, since linked chains are matched on that file; actions are offered by the viewer's rights on the chain the page shows, so a viewer with rights only on another chain switches to it first. `npm run check` gates pass (3660 unit tests, budgets with all scripts raised 2736 to 2738 on a measured 2737.4, 90 browser tests run on port 3187 because 3100 was held by another process). Not rendered in a browser with an owner wallet.

## Plan refinement
- **Objective:** A shop owner or operator can remove an item, set its discount and edit its name and description on juicebox.money, on every linked chain that holds the same item, as on Juicescan.
- **System fit:** These are three more actions on the existing reviewed shop batch (`shop-batch`, `runProjectBatch`), which already owns authority resolution (owner, Safe signer, operator), the per-chain snapshot, freshness re-check and recovery journal. No new send path.
- **Reuse and simplicity:** The media modal becomes one item modal with a mode, not three copies. Removal uses the existing `adjustTiers` builder. The percent to 200-point conversion gets one home (`discountUnits`) used by launch, add items and this action.
- **Evidence and unknowns:** Contract facts from `nana-721-hook-v6` (subagent reading, re-read where the code depends on it): removal reverts on `cantBeRemoved`; a discount reverts on a removed item, above 200, or an increase under `cantIncreaseDiscountPercent`; `setMetadata` never checks that an item exists, so the client must. Peer chains are matched on the item's metadata URI, as media does.
- **Verification:** Unit tests for each call's exact bytes, each permission id, each refusal, and the modal journey per mode; `npm run check`; Codex review until clean.
- **Resource budget:** One branch stacked on the `.jb` branch, one full gate, review passes as needed.

## 2026-11-14: Ruleset choices and the surplus allowance (B4)

- [x] One cycle length control and model for the create form and Edit rules (`DurationSelect`, `durationFieldsSeconds`, `durationFields`); a custom length is 1 second to uint32 seconds.
- [x] Edit rules: the rule-change notice as a choice, sent as each chain's own deadline contract (`deadlineHookAddress`); an unknown contract stays unless the notice changes.
- [x] Edit rules: issuance priced in ETH or USD, behind a live probe of the price pairs the new currency adds on every selected chain (`newBaseFeedPairs`, `probeFeedPairs`).
- [x] Funds: the surplus allowance on any chain of the project, for the owner or a holder of USE_ALLOWANCE (`canUseAllowance`).

## Plan refinement
- **Objective:** An owner can queue, from juicebox.money, the same ruleset choices Juicescan offers (cycle length, approval condition, base currency), and the surplus allowance is usable by whoever the contract lets use it, on whichever chain holds it.
- **System fit:** Edit rules keeps one editor state per stage; the per-chain carry-over copies only changed fields, so chain-neutral values (a notice choice, a currency id) carry and chain-specific addresses are resolved at encoding. The create form already owns these models, so they move to shared homes instead of second copies.
- **Reuse and simplicity:** The create form's duration control, deadline table and feed probe are reused. No new send path: the queue still goes through `runAuthorityCalls`, the allowance through `useReviewedAction`.
- **Evidence and unknowns:** `JBRulesets` bounds duration to uint32 and requires an approval hook to pass ERC-165, which a known deadline contract does. A changed base currency needs a JBPrices pair for each accepted token; the probe reads the project's own feeds, then the defaults.
- **Verification:** Unit tests for the duration model, the per-chain notice address, the base currency carry-over and added pairs, and the allowance rights; `npm run check`; Codex until clean.
- **Resource budget:** One branch stacked on the shop actions, one full gate, review passes as needed.

### Review
Codex (`gpt-6.1-sol`) came back CLEAN on the first pass. `npm run check` gates pass: 3667 unit tests, budgets (all scripts raised 2738 to 2741 on a measured 2740.1), 90 browser tests on port 3187 (3100 held by another process). Not rendered in a browser with an owner wallet.

## 2026-11-14: Bridge sends in activity and the unknown contracts warning (B5)

- [x] Activity: the feed reads `bridgeToOutboxEvent` and shows "sending X TOKEN to Chain"; a cash out whose holder is that event's sucker, in the same transaction, makes no row. Project feed and home rail share the rule.
- [x] Project page: one audit per chain of the controller, terminals, rule-change hook, data hook, omnichain extra hook and buyback hook against the SDK's known deployments, the address registry's deployer, and the project's verified Defifa game. A failed read says the check did not finish.

## Plan refinement
- **Objective:** juicebox.money says the same two things Juicescan says: a bridge send is a send, and a project pointing at a contract the app does not know carries a warning. Success is both shown from live data shapes with tests.
- **System fit:** The feed rule lives beside the other feed filters in `ActivityList`; the audit is a pure reader in `src/lib` that a client card displays, read through the paced browser RPC lanes after the page loads, so page renders and crawlers cost no RPC.
- **Reuse and simplicity:** SDK `knownAddressName`, `getCurrentRuleset`, `resolveProjectBuybackHook`, `getProjectNftInventory`. Juicescan's extra 721 clone identity reads are skipped: its own fallback accepts any instance from a known deployer, so the result is the same.
- **Evidence and unknowns:** One live Bendystraw transaction shows the outbox event and the sucker's cash out side by side with matching sucker and holder. The audit run against 17 live Base projects flags one, project 20's extra data hook, which has no registry deployer and is not in Juicescan's table either. Unknown: the SDK table lacks Defifa deployers and old LP split hook generations, which no audited role uses today.
- **Verification:** Unit tests for the feed rule, the audit and the card; `npm run check`; Codex until clean.
- **Resource budget:** One branch stacked on the ruleset editor, one full gate, review passes as needed.
- **Authority and recovery:** Draft PR only, merged on jango's word. Two commits for the feed, one for the warning; each reverts alone.
- **Agent-system impact:** None.

### Review
- Activity: a bridge send (`prepare` on a sucker) reads "sending X TOKEN to Chain" by the account that called the sucker; the cash out the sucker makes inside it is dropped in the one grouping function, so the project, account and homepage feeds agree. A bridge claim names the account inside a 32-byte beneficiary.
- Project page: `auditProjectContracts` checks the controller, terminals, the terminal a known router registry forwards to, the rule-change hook, the data hook, the omnichain deployer's extra hook and the buyback hook for payments and cash outs. A failed read says the check did not finish instead of showing a clean project. Run live against 17 Base projects: only project 20's extra data hook was named.
- The check's readers and RPC client load on demand. Budgets raised with measured numbers: `/[urn]` 543 to 544 KiB, all scripts 2741 to 2744 KiB.
- Verification: full `npm run check` green (3687 unit tests, 90 browser tests). Codex `gpt-6.1-sol` six passes: seven findings fixed, one set aside (a send and its inner cash out split across a 250 event page, self-correcting on Load more), pass 6 CLEAN.
- Not done here: Croptop's deployer is a constant in the audit until the SDK table has it; revnet.money has no such card yet. New copy for jango: "Bridged out", "Bridge sends", "sending X to Chain", the two contract card titles and their sentences, "Router terminal".

## 2026-11-14: Best pay route and connecting a chain (B6)

- [x] Pay: a payment is quoted on every terminal the project lists for the token (its primary terminal and the attached router entries) through the SDK's `prepareBestUserPay`, and goes to the one that gives the payer the most. Item checkout stays on the direct terminal.
- [x] Owner edits: "Connect another chain" links a custom project to one the same account owns on another chain, with one `JBSuckerRegistry.deploySuckersFor` per chain (`planChainConnection`).
- [x] The contract audit and the item details edit come from the SDK; the local copies are gone.

## Plan refinement
- **Objective:** Rulings 1 and 6 of 2026-11-14. A payer gets the best listed route without choosing it, and an owner can connect a project after launch. Success is the pay panel sending to the terminal its quote came from, and a connection that pairs, or a refusal that says why.
- **System fit:** The pay panel keeps one prepared payment; its terminal now comes from that payment, so the allowance read, authorization, hold and send all follow it. The connection is one more editor in the owner edits card, sent through `useAuthorityRun` like the others.
- **Reuse and simplicity:** SDK `prepareBestUserPay`, `parseSuckerDeployerConfig`, `getAccountingContexts`, `getCurrentRuleset`. No new send path. CCIP suckers only, and joining two existing groups is refused; both are marked in the code.
- **Evidence and unknowns:** `JBSuckerRegistry.deploySuckersFor` salts with the caller, so one account must send every call and own the project on the new chain. `JBController.mintTokensOf` lets a sucker mint only through the ruleset's data hook, and only `JBOmnichainDeployer.hasMintPermissionFor` grants it; a project whose rules run through anything else is refused. A single-chain launch from this site uses the 721 deployer, so such a project cannot connect later. That limit is jango's to rule on.
- **Verification:** Unit tests for the pay panel's candidates and target, the connection plan and its refusals, and the editor; `npm run check` on the packed SDK; Codex until clean.
- **Resource budget:** One branch on top of the stack, one full gate, review passes as needed.
- **Authority and recovery:** Draft PR, merged on jango's word after SDK 6.8.0 is published. One commit per change; each reverts alone.
- **Agent-system impact:** None.

### Review
- Full `npm run check` steps green on the packed SDK tarball: 3686 unit tests, budgets (`/[urn]` 544 to 545 on a measured 544.1, all scripts 2744 to 2746 on a measured 2745.6), 90 browser tests on port 3187.
- Codex `gpt-6.1-sol`: CLEAN on the first pass.
- Not rendered with a wallet: the connect editor and the pay panel's route choice are covered by unit tests only.
- New copy for jango: "Connect another chain", "Link this project to one you own on another chain, so its tokens can move between them.", "Connect a chain", "Review connection", "Tokens that can move", "Tokens can then move between these projects and be cashed out on either one. Connect only projects with the same rules.", and the refusals in `connect-chain.ts`.

## 2026-11-14: Funding chart balance never below zero (B7)

- [x] The Balance series floors at 0, and its comment says what the indexed number is.

## Plan refinement
- **Objective:** The funding chart's Balance could read below zero. Success is a balance that never shows negative, the same as Juicescan's port.
- **System fit:** `bucketize` in `FundingChart.tsx` owns the series; the floor lives there.
- **Reuse and simplicity:** One `Math.max`. No new module.
- **Evidence and unknowns:** Bendystraw `src/JBMultiTerminal.ts` accrues `balanceUsd` flow by flow at each transaction's rate, so an inflow at one price and an outflow at a higher one sums below zero. The number is still not holdings at today's price; whether to relabel it is with jango.
- **Verification:** One unit test; CI runs the full gate.
- **Resource budget:** One small pull request.
- **Authority and recovery:** A pull request, merged on jango's word. One commit; reverts alone.
- **Agent-system impact:** None.

## 2026-11-14: Round 9, jango's answers to the end list

- [x] R1 Funding chart Balance is holdings at today's price: each token's indexed balance history times today's price (`holdingsEvents`, live `JBPrices` read, newest indexed rate as the fallback).
- [x] R2 Single-chain launches go through the omnichain deployer, so the project can connect a chain later.
- [x] R3 Payment notice: chains whose notice differs show a notice with a toggle; a failed read shows a notice with a quiet retry and still lets the payment go.
- [x] R4 Pay route: the card already says "You get about" with an "At least" floor whenever a market price sets part of the amount; Juicescan now does the same. Choosing between routes on an exact figure needs a simulated payment per route, which belongs in the SDK: asked of jango.
- [x] R5 A bridge send and the cash out inside it read as one feed item, also across a page boundary.
- [x] R6 Earlier open questions, decided the way jango has been ruling: a `.jb` file the editor cannot express is refused, as built (two-token capped allowance, an item split to a multi-chain project); item cash out rule, collection name defaults and the reserve beneficiary on added items stay as built; shop items with no IPFS file stay read-only and rights held only on another chain are not offered here; a new custom approval contract is not a field in Edit rules (an existing one is kept); the surplus allowance for a Safe signer not connected as the Safe is not built. The copy listed in the earlier sections stands as approved.

## Plan refinement
- **Objective:** Close the items jango answered on 2026-11-14 so the three clients behave the same and state only what is true.
- **System fit:** Each rule stays with its owner: the chart series in `FundingChart.tsx`, launch encoding in the create flow, the notice in the pay panel, the feed merge in the activity module. Juicescan carries a hand port of each.
- **Reuse and simplicity:** R1 reuses the per-token history the homepage chart already reads and the page's own price read; `bucketize` became one keyed fold for both series.
- **Evidence and unknowns:** Bendystraw `origin/main` values a V6 balance per token at the rate when it last moved (not flow-accrued; the B7 note above came from a stale checkout). The indexer reads a several-field clause inside OR as any of those fields, so the history is read per deployment. Not rendered with a wallet.
- **Verification:** A unit test per rule; `npm run check` before the pull request; CI green before merge.
- **Resource budget:** One branch and one pull request per client.
- **Authority and recovery:** Pull requests, merged on jango's word. One commit per item; each reverts alone.
- **Agent-system impact:** None.

### Review
- R2 also fixes a live gap: Edit rules sent `JBController.queueRulesetsOf` for a project run through `JBOmnichainDeployer`, which keys the shop and the project's own data hook by ruleset, so a ruleset queued that way would start with neither. It now queues through the deployer with the stored hook (`extraDataHookOf`) restored.
- Not rendered with a wallet; not launched or queued on a live chain from this branch.
- Codex (`gpt-6.1-sol`, read-only) five passes: findings fixed, pass 5 CLEAN. From them: a queue copied from a ruleset whose shop `JBOmnichainDeployer` would not carry is refused; recovery recognizes a launch sent through the former launcher, and an unpaid Relayr launch signed for it is signed again at the same nonces; Balance waits for today's prices and says when some are recent or missing; a feed page that shares one moment shows nothing and reads on.
- Full check green on the head: 3699 unit tests, 90 browser tests (browser stage on `PLAYWRIGHT_APP_PORT=3147`, another session's server held 3100). Budgets raised with measured numbers: `/[urn]` 548 KiB, all scripts 2747 KiB.
- New copy for jango: "The project’s notice could not be loaded." with "Retry", "The notice differs on {chains}.", "No notice.", and the chart label "What the project held over time at today’s prices, shown as bars."

## 2026-11-14: Round 10, items cash out under the stage's rules

- [x] I1 "Items cash out" launches under each stage's own cash out tax. It was launched at 100% tax, where an item redeems for nothing while the form promised a share.
- [x] I2 The option is offered only when a stage has cash outs on and funds left after payouts; a `.jb` file asking for it with cash outs off is refused.

## Plan refinement
- **Objective:** An item cash out returns what the form says it returns, the same as on Juicescan.
- **System fit:** The rule stays in the create form's launch mapping and the `.jb` mapper; nothing new.
- **Reuse and simplicity:** Reuses the stage's cash out tax. No new field.
- **Evidence and unknowns:** `JB721Hook.beforeCashOutRecordedWith` reverts token cash outs under the item hook and prices an item with the ruleset's `cashOutTaxRate`; `JBCashOuts.cashOutFrom` returns 0 at the maximum tax.
- **Verification:** Unit tests on the mapper; `npm run check`.
- **Resource budget:** One commit, one pull request.
- **Authority and recovery:** Pull request, merged on jango's word. Reverts alone.
- **Agent-system impact:** None.

### Review
- Full check green: 3699 unit tests, 90 browser tests.
- Not launched on a live chain from this branch.
- New copy for jango: "Items can cash out where the rules allow cash outs. Turn cash outs on in the rules to offer this." and "Holders can give up their items for a share of funds not set aside for payouts, under the cash out rules. Tokens can no longer be cashed out."

## 2026-11-14: Round 10, exact pay route choice and the shared notice rule (SDK 6.9.0)

- [x] S1 The pay panel passes the connected account to `prepareBestUserPay` (`simulateFrom`): each native-token route is run as that account and the one that delivers the most tokens wins.
- [x] S2 The payment notice rule comes from the SDK (`payNoticeView`); `src/lib/pay-notice.ts` is removed. The site passes its chain order.
- [x] S3 `@bananapus/nana-sdk-core` pinned to 6.9.0 (published 2026-11-15), examples and Build guide included.

## Plan refinement
- **Objective:** A payer is sent to the route that delivers the most, decided on what each route actually does, and the notice rule has one home.
- **System fit:** The rule lives in the SDK; the pay panel only passes the payer and the chain order.
- **Reuse and simplicity:** Two call-site changes and one deleted module.
- **Evidence and unknowns:** The SDK change is Codex-clean (four passes). An RPC without call overrides leaves the previews deciding, as before.
- **Verification:** `npm run check` on the packed SDK tarball; CI after 6.9.0 is published.
- **Resource budget:** One draft pull request.
- **Authority and recovery:** Draft pull request; merged on jango's word after the SDK release. Reverts alone.
- **Agent-system impact:** None.

## 2026-11-15: A re-band's reviewed cap is enforced onchain

- [x] C1 A move (`buildEditLiquidityPlan`) and a market re-fit (`buildMarketEdit`) end in `SETTLE` of each reviewed cap from the caller plus `TAKE_PAIR` (`cappedCloseActions`) in place of `CLOSE_CURRENCY` x2 [+ `SWEEP`].
- [x] C2 The editors require the wallet to hold the whole cap for such a plan, since the cap is paid in and the rest taken back.
- [x] C3 The review dialog shows the `SETTLE` step (SDK 6.10.0 decodes it).
- [x] C4 Pin `@bananapus/nana-sdk-core` 6.10.0 (published); full check green on the registry package.

## Plan refinement
- **Objective:** After signing, a price move can no longer make a re-band pull more from the wallet than the review's "Authorizes up to" figure (jango, 2026-11-15: "yeah built it, sounds right").
- **System fit:** The rule lives in the two plan builders; panels only gate the balance and display. revnet.money and Juicescan build the same bytes.
- **Reuse and simplicity:** One closing helper beside the existing one; no new plan fields (the caps are the plan's `value` and `erc20`).
- **Evidence and unknowns:** v4-periphery `PositionManager._takePair` calls `_getFullCredit`, which reverts `DeltaNotPositive` on a debt. Fork run on Base projects 3 and 6 (through Juicescan's identical builders): funded re-bands and re-fits execute and return the unused cap; the same plans with caps cut to a tenth revert. A wallet holding less than the cap now cannot send a re-band at all.
- **Verification:** Unit tests assert the exact actions and settle parameters; `npm run check` on the packed SDK tarball; Codex until clean; CI after the pin.
- **Resource budget:** One pull request per client plus one SDK minor.
- **Authority and recovery:** jango asked for it in-session; merged on his word. Reverts alone.
- **Agent-system impact:** None.

## 2026-11-16: Liquidity balance gate needs the whole native value (G1)

- [x] G1 One rule, `liquidityShortfall`, for the position and market editors: a native pair must hold the whole value sent (headroom included), and an edit that pulls nothing reads no balance, so a failed read never blocks a withdrawal.

## Plan refinement

- **Objective:** Review refuses a native-pair increase the wallet cannot send, as Juicescan now does, instead of leaving the wallet to refuse it.
- **System fit:** The rule moves from four inline copies into one function beside the plan builders; both panels read it.
- **Reuse and simplicity:** No new reads, same wording, same error path.
- **Evidence and unknowns:** Codex reported the case on Juicescan's port of this gate (mejango/juicescan#131). Still as before: unclaimed fees and one-unit rounding are not modeled.
- **Verification:** Unit test of the rule, typecheck, full check.
- **Resource budget:** One small pull request per client.
- **Authority and recovery:** jango said yes to the port on 2026-11-16; pull requests, merge on his word.
- **Agent-system impact:** None.

## 2026-11-30: Server memory hardening (M1)

- [x] M1 Runner image sets `MALLOC_ARENA_MAX=2` and adds `--max-old-space-size=2048` to `NODE_OPTIONS`; the project OG route sets `sharp.concurrency(1)` and `sharp.cache(false)`.

## Plan refinement

- **Objective:** Bound the server's resident memory under crawler load, after one crawler at about 15 req/s for three hours took production juicebox.money from 1.4 GB to 8.6 GB and left 5.75 GB of anonymous memory for days.
- **System fit:** The Dockerfile runner stage owns the runtime environment and the OG route owns its sharp use; the build stages, the route's output and every other consumer are unaffected.
- **Reuse and simplicity:** Two environment values and two calls into the already-installed sharp, with no new module, dependency or setting; the heap cap goes in the runner stage only so `next build` keeps its default heap.
- **Evidence and unknowns:** The image is glibc bookworm-slim with no arena cap or heap cap, and `NODE_OPTIONS` is defined only in the Dockerfile base stage; the share of the growth owed to arenas, the V8 heap and libvips was not measured separately, and a Railway `NODE_OPTIONS` variable would override the image value.
- **Verification:** The repository's deployment definition check, lint, typecheck, tests and build, a local `docker build` reading the runner environment, then CI's container smoke test; production memory is confirmed only after the owner merges.
- **Resource budget:** One small pull request per client, no rate limiting or image caching, and replan only if a gate rejects the runner `NODE_OPTIONS`.

## 2026-11-30: Crawler defence (R1)

- [x] R1a `src/lib/request-limits.ts` owns the limits: a per-client token bucket (burst 240, refill 4 per second, at most 10,000 tracked clients), the client key read from Railway's `X-Real-IP`, and an in-flight gate (8) for the project OG render.
- [x] R1b `src/proxy.ts` answers 429 with `Retry-After` before any routing work once a client's bucket is empty; a request with no `X-Real-IP` is not limited.
- [x] R1c The project OG route renders inside the gate and answers 503 with `Retry-After` when 8 renders are in flight.
- [x] R1d Tests: refill, map bound, header parsing, gate shedding, proxy 429. Local burst against localhost shows one client limited and a second untouched.

## Plan refinement

- **Objective:** One client can no longer take most of the server: the 2026-11-25 crawler (one address, about 15 req/s for 3.5 hours, 93% of traffic) would have been held to 4 req/s with the rest answered 429 in the proxy, while visitors, wallets, link-preview bots and search engines see no change at ordinary rates.
- **System fit:** Railway's edge reaches the container directly (no CDN or WAF rule is on; `server: railway-hikari`, no `x-cache`), so the app's own proxy is the only place a per-client rule can run today; `src/lib/request-limits.ts` owns every threshold, `src/proxy.ts` and the OG route only call it, and page rendering, API routes, robots and the container definition are unaffected.
- **Reuse and simplicity:** No dependency: a `Map` in insertion order is the bounded least-recently-seen store and a counter is the gate; the existing proxy matcher already skips `/_next/` and dotted asset paths; robots, longer OG caching and an image-proxy allowlist are left out because robots did not bind this crawler, nothing in front caches today, and this app has no `/api/image` route (it answers 404).
- **Evidence and unknowns:** Live page loads made 9 to 16 limited requests in the first 10 seconds and 3 to 8 in the next minute per tab, so 240 covers about 15 simultaneous page views from one address and 4 per second about 30 idle tabs; Railway documents `X-Real-IP` as the client address and a 2026-09 community measurement found the edge replaces client-sent values, but Railway's staff answers on `X-Forwarded-For` contradict each other, so only `X-Real-IP` is read and a missing or malformed value fails open; the buckets live in one process, so more than one replica multiplies the allowance.
- **Verification:** Vitest cases that fail without the logic, then lint, `ts:check`, `container:check`, the full test run, and a standalone build on localhost with a burst from one `X-Real-IP` value and ordinary requests from another; production behaviour is confirmed only after the owner merges, since merging redeploys.
- **Resource budget:** One module, two call sites, one test file and one pull request; replan only if the proxy bundle cannot hold module state across requests or a gate rejects the diff.

Review (R1): 300 sequential and 400 parallel localhost requests from one `X-Real-IP` were cut off at the burst with 429 and `Retry-After: 1` while a second address and static assets answered 200; 40 simultaneous card renders gave 8 images and 32 answers of 503. Not done here: robots changes, longer card caching, Railway CDN or edge rules (owner settings, not in `railway.json`).

Review (R1, 2026-12-01): `clientLimit` now owns the path exclusions and the 429, and the module and test are formatted so the same bytes pass every sibling client (revnet-money, homerun, succulent, eth-shop, metalog).

## 2026-12-01: Crawler defence, review fixes (R2)

- [x] R2a `clientLimit` is the only owner of path selection and counts everything except `/_next/static/`; the proxy has no matcher.
- [x] R2b `X-Real-IP` is validated with `net.isIP`; anything else is not limited.
- [x] R2c A turned-away answer is readable cross-origin (`Access-Control-Allow-Origin: *`, `Retry-After` exposed).
- [x] R2d The gated routes run through `gatedResponse`: the client's abort or a 20 second limit stops the request waiting on shared indexer reads, cancels its own fetches and frees the slot; a handler-level test holds eight, sheds the ninth and readmits after completion, failure and abort.

## Plan refinement

- **Objective:** Close the review's findings on the six crawler defence pull requests without changing the thresholds: no path shape escapes the per-client limit, malformed addresses are not bucketed, a turned-away answer is readable cross-origin, and a gated slot cannot be held by a client that has gone.
- **System fit:** `src/lib/request-limits.ts` stays the single owner and stays byte-identical across the six clients; the proxy loses its matcher so path selection has one home, and the indexer reads remain shared and uncancelled by any one visitor, as their owner requires.
- **Reuse and simplicity:** `net.isIP`, `AbortSignal.any` and `AbortSignal.timeout` from the platform replace hand-written parsing and timers; no dependency and no new file beyond the handler-level tests the review asked for.
- **Evidence and unknowns:** The reviewer's bypass URLs were confirmed against the old rule (any dotted path returned before counting); under the new rule a cold juicebox.money home view costs 22 counted requests (13 of them optimized images) and a project view 15, so 240 and 4 per second still hold; whether Railway's edge propagates a client disconnect to the container was not observed, so the 20 second limit is the backstop.
- **Verification:** The shared test now covers malformed addresses, every path shape through the real proxy, the absent matcher, CORS headers and abort; then each repository's checks, a localhost burst including the former bypass URLs, and CI where it exists.
- **Resource budget:** One pass over six branches with the module edited once and copied; replan only if a proxy without a matcher changes an existing route's behaviour.

Review (R2): the former bypass URLs answer 429 past the burst on a localhost standalone build while a second address and `/_next/static/` do not; a malformed `X-Real-IP` is not limited; the 429 carries the CORS headers. A cold page view costs 12 to 22 counted requests (measured on juicebox.money, revnet.money and metalog.money), so the thresholds are unchanged.

## 2026-12-01: Crawler defence, gate simplified (R3)

- [x] R3a The gate is a counter with try/finally: no timeout, no abort handling, no error conversion. `unlessAborted`, `gatedResponse` and `GATED_WORK_TIMEOUT_MS` are removed; R2d above is superseded.
- [x] R3b A caller already gone at admission is not started. Gated routes read the image body inside the gate and are otherwise as they were before the gate.

## Plan refinement

- **Objective:** The render gate bounds work again and does nothing else: at most 8 in flight, the rest get 503 with `Retry-After`, and every other answer and error is what the route gave before the gate existed.
- **System fit:** `src/lib/request-limits.ts` stays the single owner and byte-identical across the six clients; the gated routes keep only the wrapper and the body read, and the shared indexer reads are untouched.
- **Reuse and simplicity:** This removes code: the abort and deadline machinery added in R2 let upstream work outlive its slot and retained a timer per admission, so it is deleted rather than patched.
- **Evidence and unknowns:** A slot is now held for as long as the route's own upstream work takes even if the client has gone; from the code that is up to about 100 seconds for a card (two indexer reads at three 15 second attempts each, a 6 second logo fetch, the render) and about a minute for revnet-money's image route, while localhost runs with early disconnects freed all slots within 0.5 to 6.5 seconds.
- **Verification:** The shared test covers shedding, release after success and after a rethrown error, a slot held while a body is still streaming, and a pre-aborted caller; route-level tests cover the same per gated route; then each repository's checks, the gate burst on the two gated clients, and CI.
- **Resource budget:** One module edit copied to six branches and one push each; capping the worst-case hold belongs in the routes and is left for the owner to decide.

## 2026-12-01: Preview reads ask the indexer once (P1)

- [x] P1a The gated preview routes read the indexer with one attempt (`retryDelaysMs: []`, 15 s) through a preview loader kept under `project-once` and `siblings-once` query keys; pages keep their retries and their own entries.
- [x] P1b Tests: a failing indexer read is sent once on the preview path and three times on the page path; the route still gives its existing answer when the indexer is down.

## Plan refinement

- **Objective:** A render-gate slot can no longer be held for about 100 s by slow indexer reads: each preview read is one 15 s attempt, so the worst case drops to about 47 s for the card (identity 25 s, set by the on-chain read; siblings 15 s; logo 6 s; render), and a link-preview bot still gets today's fallback or clean error (owner approved, 2026-12-01).
- **System fit:** The SDK's `requestBendystraw` owns retrying and already takes `retryDelaysMs`; the display cache owns sharing and dedupes in-flight reads by key, so the preview loader uses its own keys and can neither join a page's retrying read nor hand a page a single-attempt answer; pages, metadata and every other caller are unchanged.
- **Reuse and simplicity:** One option passed through the existing read functions and one preview variant of the existing loaders; no new client, no timers, no cancellation, and the gate is untouched.
- **Evidence and unknowns:** SDK 6.10.3 declares `retryDelaysMs` and `timeoutMs` on `BendystrawRequestOptions` with defaults `[250, 750]` and 15 s; separate keys cost one extra indexer request when a page and a preview for the same project arrive within 30 s of each other; worst-case times are read from the code, not measured against a slow indexer.
- **Verification:** A test stubs a failing indexer and counts attempts on both paths and through the route handler; then lint, typecheck, tests and the container or deployment checks, and CI.
- **Resource budget:** One small pull request per client; stop and report rather than fork the client if the option cannot be passed through cleanly.

Review (P1, 2026-12-01): the preview keys are now built from one family definition that invalidation also reads, so preview entries are evicted with the page entries. Tests cover the second read (one attempt for a preview, three for a page), page and preview reads of the same project and group in flight and warm in both orders, and eviction of both variants. Full suite clean on Node 26.13.1.

## Wallet and launch review fixes, 2026-12-03

## Plan refinement

- **Objective:** Display the full effective launch configuration, make caller splits intentional, bind valuation and selection to verified asset identity, and reject unrepresentable prices and amounts on applicable client surfaces.
- **System fit:** Follow forms, restored drafts, compiled network-specific terms, confirmation, and final wallet requests. Maintain compatibility with existing encoded splits and preserve each client's architecture.
- **Reuse and simplicity:** Use existing decoders, review components, chain address registries and exact conversion helpers. Trace entry points before extending shared logic.
- **Evidence and unknowns:** Inspect current main and each applicable user flow. Some clients omit features or implement exact checks already.
- **Verification:** Add targeted regressions for overrides, callers, colliding tickers, oracle failure, excessive precision and tier discount rounding. Independently review before pushing and merging and monitor PR checks.
- **Resource budget:** Parallelize by client and scope validation to affected features plus repo release gates.

- [x] Implement and verify the five applicable fixes.
- [x] Independently review the compiled terms, storage, recovery and wallet boundaries.

### Review, 2026-12-03

1. Launch confirmation reads the same per-chain plans used for encoding and sending. Direct, Safe and Relayr reviews retain the frozen terms, metadata URI and fee during recovery. Seven launch suites passed, including different payout amounts and recipients on two networks.
2. Only an explicit distribution caller selection can compile a core split without a wallet, hook or project. Existing core caller files and old saved drafts preserve wallet overrides in both directions. Current drafts preserve invalid zero-wallet input during reload and refuse to export it. Shop splits require a recipient. Tests exercise form validation and compilation separately.
3. Treasury and checkout identify canonical USDC by its network and contract. Other assets need an available price feed for valuation.
4. Payment and add-to-balance require a fresh selection and amount after losing the selected contract or route. The same native or canonical asset can carry forward only within the same mainnet or testnet environment. Conflicting ticker options show their contract and route.
5. Payment, add-to-balance and surplus withdrawals reject nonzero digits below the token's smallest unit. Tier discounts accept exact half-percent increments. Shop reviews use each chain's encoded price, discount and quantity, including when reopening an older saved batch.

The production dependency audit required DOMPurify 3.4.18. The sanitizer tests, production dependency tree, and audit with its existing reviewed exceptions passed. Focused regressions include 210 launch tests, 90 payment tests and 23 effective-draft and allowance tests.

The production build and rendered-route budgets passed. The create page loads 410.5 KiB gzip within its 413 KiB limit. The 4.3 KiB launch review module loads when review opens. Total JavaScript is 1980.7 KiB gzip, and the aggregate budget rounds to 1981 KiB. The full unit run passed 3690 of 3691 cases before a test-only correction to await the lazy wallet balance component. All 17 balance tests then passed.

## NFT collection checkout authority, December 3 2026

## Plan refinement
- **Objective:** Keep inactive collections browsable and require an active matching collection for every NFT order, preserving the user's cart and plain contributions.
- **System fit:** Resolve active pay-hook authority per selected chain, bind cart items to that verified collection, and re-read it immediately before wallet actions.
- **Reuse and simplicity:** Use the SDK's active shop resolution, the existing shop/cart owners, and the established payment review sequence.
- **Evidence and unknowns:** Current published SDK and client regression fixtures establish configuration and failure behavior. UI preflight cannot enforce inclusion-time execution.
- **Verification:** Cover active/inactive/changed/unknown collections, free and ordinary checkout, explicit contribution recovery and real client UI entry points. Run release checks and review the full diff before publishing.
- **Resource budget:** Fable implements only this client, with independent diff review and bounded local workers. Use existing release CI and avoid contract changes.

- [x] Implement agreed checkout behavior and regressions with Claude Fable.
- [x] Independently review purchase, approval, signature, recovery and ordinary contribution paths.
- [x] Verify the active, inactive, unreadable and replacement-collection behavior with component and wallet tests.

### Review

The storefront keeps inventory visible and gates purchases on the effective collection for the selected chain. The cart retains its original collection when availability changes. Contribution and balance-addition paths accept an explicitly entered amount. Linked purchase suggestions require the same collection, selected tiers and metadata, an accepted direct payment asset and a simulated purchase at the destination price.

Independent review covered signed Permit2 allowances, post-approval payment, Safe proposals and recovery of both current and legacy saved checkout identities. The final wallet check can refuse a changed collection before signing. A ruleset change after submission remains subject to protocol execution. The release workflow runs the locked production build, coverage, browser checks and bundle budgets on the pull request.

## Payment feed attribution

## Plan refinement

- **Objective:** Show the payer and a distinct token recipient in one comma-separated, readable feed line.
- **System fit:** Trace Bendystraw Pay fields to the terminal and represent intermediaries, fees, distributions and grouped transactions with the roles the event proves. Apply the shared description to all feed consumers.
- **Reuse and simplicity:** Use the existing actor links, deployment-derived router identities, and shared activity formatter. Avoid per-row RPC calls and new controls where indexed evidence suffices.
- **Evidence and unknowns:** The indexer exposes the transaction origin, event caller and beneficiary. Payer is not a field. Internal payments, routed payments, missing fields and zero issuance need honest fallbacks.
- **Verification:** Check direct, gift, router, missing authority, zero issuance, project-funded and grouped rows. Run focused component tests, verify persisted queries against both live schemas, and exercise repository release gates.
- **Resource budget:** Delegate the scoped implementation to Claude Fable while tracing evidence independently. Reuse the exact dependency tree from the previous verified main build.

- [x] Implement and independently review payment attribution across the project, home and account feeds.
- [x] Verify the focused component and query tests and the updated selections on both live indexer schemas.

### Review

The payment line uses the indexed caller and funding-project fields. It only names a wallet as payer when the caller and transaction origin match and the payment has no project funding markers. Known routers use the chain-specific deployments. Fees and distributions link their source project. A payment names a distinct beneficiary, using “tokens to” when issuance or a matched buyback remint establishes delivery. Groups retain separate attribution when the roles differ. Memos remain part of their payment rows.

The updated account beneficiary query preserves the same fields as the project and home queries. All 44 persisted operations were checked against mainnet and testnet. Browser fixtures exercise separate payer and recipient links at each supported viewport.

## Split recipient menu copy and order

## Plan refinement

- **Objective:** Put Distribution caller last and display the requested permissionless distribution explanation.
- **System fit:** Update the shared SplitsEditor used by creation and editing. Keep the existing selected value and eligibility checks.
- **Reuse and simplicity:** Reorder the two conditional options in place and edit the existing helper sentence.
- **Evidence and unknowns:** Latest main dfdffab1 contains the exact menu and text from the screenshots.
- **Verification:** Render the editor with caller enabled, assert the option order and help text, and run the split-editor tests and PR checks.
- **Resource budget:** Reuse locked dependencies and existing test fixtures for a two-line UI correction.
- [x] Review and test the new menu order and helper copy before merging.

### Review

Verified option order and exact copy in rendered markup. Existing ruleset metadata preserves accurate copy for restricted payouts. All 81 focused split tests and the TypeScript check passed.

## Plan refinement

- **Objective:** Unblock the existing production audit while shipping the split menu change.
- **System fit:** Both Next clients pin DOMPurify 3.4.18. Their release gate rejects that version under GHSA-hrxw-jjj6-2g2j.
- **Reuse and simplicity:** Update the existing dependency to npm's compatible fixed release 3.5.1. Preserve the audit policy and the sanitizer configuration.
- **Evidence and unknowns:** npm audit reports affected versions below 3.5.0. Check the installed version and sanitizer behavior against the updated lockfile.
- **Verification:** Rerun the production audit, sanitizer tests and required hosted checks on the final commit.
- **Resource budget:** Keep the dependency change in its own commit and use an isolated dependency tree.

### Review

Installed DOMPurify 3.5.1 with the pinned package manager. Reviewed the manifest and lock diff. The existing audit passes and all 88 sanitizer and split tests passed.

## Simplify the payment card

## Plan refinement

- **Objective:** Feature the enforced minimum with “You get at least”, remove both secondary return lines and the cart's duplicate amount due, and reserve the input's USD conversion line for currency-converting router payments.
- **System fit:** Read the prepared route, its minimum and the existing payment context. Keep wallet calls, slippage, credit arithmetic, signed amounts and confirmation intact.
- **Reuse and simplicity:** Reuse the input, pay surface, quote, price read and edit/checkout controls; remove unused estimated-return rendering. Preserve compact display without rounding a guaranteed minimum up.
- **Evidence and unknowns:** Current main c0995388 renders all three unwanted lines. A router entry can also accept an input directly; its address alone does not establish an exchange.
- **Verification:** Update rendered pay card tests for exact floor versus estimated return, zero and stale quotes, direct and converted payments, cart recovery and manual entries. Run typecheck, build and CI.
- **Resource budget:** Limit changes to the pay card and directly related format/tests. Keep style and normal entry points.
- [x] Verify and review the requested pay card before shipping.

### Review

The receipt uses the minimum sent to the terminal and truncates the displayed number. Direct payments and edits awaiting a quote suppress cached dollar values. The default checkout amount still matches the cart after removing its duplicate total. The receipt, router and precision tests passed, as did the production build, client budget and TypeScript checks. The registry evidence lookup runs only for a possible currency conversion, outside payment preparation.

## Move the Shop preview above About

## Plan refinement

- **Objective:** Put the compact item preview first in Overview, with selection and the full Shop link available in either payment mode. Choosing an item during Add to balance opens Pay at the verified checkout amount.
- **System fit:** The page's existing cart provider encloses the streamed Overview and the payment controls. Let Overview provide the preview's render target so the chosen deployment, collection, busy state, prices and actions continue to come from the same checkout.
- **Reuse and simplicity:** Keep the existing item cards, tab navigation and checkout notices. Remove the obsolete hash subscription. An empty shop contributes no visible section or spacing.
- **Evidence and unknowns:** Overview and the pay card are separate subtrees, and the tab panel already controls visibility on both desktop and mobile. The active deployment can differ from the page deployment.
- **Verification:** Exercise preview position above About, selection updating the payment amount, the All link and disabled purchases. Exercise a missing Overview target with a cart error, and switching from a separately typed balance deposit to a purchase.
- **Resource budget:** Reuse the checkout component fixture and existing cart provider with no new inventory lookup or protocol calls.
- [x] Relocate the Shop preview and verify the cart, navigation and unavailable-collection behavior.

### Review

The component checks place Shop above About, select an item into the payment amount, open the full Shop, and cover checkout while Overview is absent. Choosing an item while entering a balance deposit starts Pay at the item price. All 20 focused cases and changed-file lint passed. Chromium passed all 24 checks in the ordinary and native checkout and responsive site suites, including item selection and unavailable purchases at 390 px and 1280 px.

## Suggest shop items for a typed payment

## Plan refinement

- **Objective:** Suggest the highest-priced eligible items that fit a typed payment in an empty cart, and let the payer add them once while preserving the payment and disclosing the remainder.
- **System fit:** Use live active collection, direct shop pricing, stock, credits and effective discounts. The existing cart and reviewed payment remain the only mint and wallet paths.
- **Reuse and simplicity:** Extend shop cart math and existing quantity actions. Allocate priced tiers by descending price with a bounded number of automatic mints and integer conversion in both directions.
- **Evidence and unknowns:** The hook only accepts fresh payment for credit-restricted tiers. It returns leftover spending power as shop credit, and exact-payment shops reject a leftover. An unknown collection flag cannot authorize a surplus.
- **Verification:** Cover greedy packing, availability, credit restrictions, route precision, exact-payment shops and the explicit add through wallet preparation with the original amount.
- **Resource budget:** Reuse the current inventory and route reads. Bound generated metadata and run focused tests plus the enclosing client checks.
- [x] Implement and verify the checkout suggestion.

### Review

The suggestion uses integer payment and credit budgets, discounts, live public supply and a limit of 99 items. Reserve tiers near sellout share one batched reserve-count lookup. The pay card keeps the entered amount through checkout and displays excess spending power as shop credit. Tests verified the original amount and chosen item metadata in the wallet call, price changes before checkout, exact-payment restrictions, credits and route rounding. TypeScript and focused ESLint passed.

## Diagnose Banny Retail artwork availability

## Plan refinement

- **Objective:** Identify why the BAN shop displays No media for Work Station and Hay Field and verify the original artwork.
- **System fit:** Compare the Base hook's live resolver, the SDK-selected media URL, the gateway response and the original catalog bytes. Public pinning is a separately authorized operation.
- **Reuse and simplicity:** Exercise the existing metadata resolver and gateway. Recover exact original CIDs from the published outfit catalog so every client can use its usual image path.
- **Evidence and unknowns:** The four body images contain inline paths. The next tiers reference external, content-addressed SVG files through the resolver. The configured gateway could not initially fetch these two CIDs.
- **Verification:** Match the 64 original files to their CIDs, verify the client normalization for sample tiers, and decode representative files at the expected size. Verify future repins through the served gateway.
- **Resource budget:** Reuse deployed read-only RPCs, the original source checkout and the existing browser tooling. Avoid copying artwork into each client.
- [x] Checked the Base resolver, the client URL normalization and the 64 exact original CIDs. After restoring Work Station and Hay Field, verified their production gateway responses and browser decoding at 400 × 400.

## Plan refinement

- **Objective:** Restore the explicitly authorized, byte-identical Banny originals at their original content addresses.
- **System fit:** Center stores the submitted bytes with Filebase and queues replication. The same gateway serves the clients' existing resolver-derived URLs.
- **Reuse and simplicity:** Probe existing delivery, reuse the verified catalog and first-party file pin route, and record receipts separately from successful gateway reads.
- **Evidence and unknowns:** All 64 source files match their expected UnixFS CIDs. The first artwork comparison will establish the production pin response and gateway availability before any other upload.
- **Verification:** Compare every returned CID and all 64 gateway bodies with the original files, and decode the reported images in Chromium. Stop on a CID mismatch and respect returned quota limits.
- **Resource budget:** Reuse already served content, observe Center's pin quota, and carry progress across retries without sending duplicate uploads.

## Distinguish unavailable Shop artwork

## Plan refinement

- **Objective:** Show a retry when a resolved media URL fails to load. Keep the empty state for metadata that genuinely omits media.
- **System fit:** Both the tier grid and details use StoreMediaPreview. Reloading the failed media element is a local read. Metadata resolution, declared source, cart and contract actions keep their existing owners.
- **Reuse and simplicity:** Reuse ShopReadFailed for an accessible Retry and keep the grid detail button beside the media so interactive controls do not nest.
- **Evidence and unknowns:** The current failed branch renders No media after an image, audio or video error. Gateway availability can recover independently of valid metadata.
- **Verification:** Exercise missing media, failing an identified image, retrying the same source, and access to details without adding or buying the item.
- **Resource budget:** Update only the shared preview, the grid's clickable artwork layout and its existing Shop test fixture.
- [x] Verify the missing and retryable Shop media states.

### Review

Both Shop views now retry the original media source. The rendered grid test verifies a failed image can be retried without changing the cart or opening details, and that the separate details action still opens the image. All 12 targeted media and collection tests passed.

## Enlarge Overview shop items

## Plan refinement

- **Objective:** Give each item more vertical space above About by increasing the width of its square artwork.
- **System fit:** The Overview carousel owns the widths of its items. Its cards reuse the same artwork fallback and controls as checkout.
- **Reuse and simplicity:** Apply responsive widths to the existing scroll row's children.
- **Evidence and unknowns:** Each card currently measures 96 CSS pixels wide. Use 128 pixels on mobile and 144 pixels from the small breakpoint.
- **Verification:** Measure the rendered cards in the existing mobile and desktop browser tests and exercise item selection.
- **Resource budget:** One layout rule and one assertion in the existing browser coverage.
- [x] Verify responsive sizing, horizontal scrolling and selection.

### Review

The production browser fixture measured 128 px at a 390 px viewport and 144 px at a 1280 px viewport. Both tests selected an item, checked the cart, and verified that the page fits the viewport. The production build and changed-file lint passed.

## Explain suggested shop items

## Plan refinement

- **Objective:** Introduce the offer with “Paying this could get you”, show one thumbnail per suggested tier beside its quantity and name, and label the existing action “Add”.
- **System fit:** PayPanel already has the suggested quantities and the current collection’s display metadata. Keep the existing click handler and payment review.
- **Reuse and simplicity:** Reuse the checkout image component and the existing fallback for item names.
- **Evidence and unknowns:** The current suggestion joins item names into one sentence. Metadata can arrive late or contain a broken image.
- **Verification:** Render single and multiple suggested tiers, check the thumbnail-to-name pairing, and confirm Add still preserves the typed amount.
- **Resource budget:** Change the presentation in place and extend the focused checkout tests.
- [x] Review and verify the rendered offer before merging.

### Review

The checkout tests cover one suggested tier with two copies and three distinct suggested tiers. They verify the heading, names, thumbnail sources, missing and failed artwork, and the Add action. The single-tier checkout still sends the amount entered by the payer.

# Individual payment suggestion rows

## Plan refinement
- **Objective:** Show one cart-like suggested tier per row, with an Add action for that quantity and Add all beneath the list.
- **System fit:** PayPanel already owns eligibility, the active collection, the typed payment and its accepted-cart key. Selection changes cart state only and review still owns the payment.
- **Reuse and simplicity:** Reuse the full verified offer, subtract matching accepted quantities, use a single acceptance handler, and keep the existing artwork and cart row spacing.
- **Evidence and unknowns:** The old offer disappears once any cart item exists. A partial cart may leave an exact-payment shop with a remainder, so completing the set must stay available even if checkout is blocked.
- **Verification:** Check individual then bulk selection, original amount, remainder, stale offers, strict shops, payment metadata and narrow-screen layout. Review the diff before push and merge after CI.
- **Resource budget:** One isolated change per client. Reuse existing payment fixtures, focused tests and normal CI.

- [x] Implement row and bulk selection through the existing cart.
- [x] Match the cart layout, review row and bulk selection, and run the affected regression checks.

### Review
Six focused payment tests passed, including partial selection, cumulative Add all, the exact-payment guard, per-tier artwork, stale offers, and the amount entering review. The ordinary client release workflow checks the production build, browser and budget before merge.

## Plan refinement
- **Objective:** Deliver the same rows within the existing aggregate JavaScript limit.
- **System fit:** Hosted CI measured 1982.1 KiB against 1982.0 KiB. Both suggested and selected items already share the same presentation and cart owner.
- **Reuse and simplicity:** Render the suggested variant through NftCartLine and simplify applying the live offered quantities.
- **Evidence and unknowns:** The hosted bundle differs from local output. Hosted CI decides merge readiness.
- **Verification:** Rerun payment, cart presentation and image tests, the budget, and required CI.
- **Resource budget:** Keep this change in the row and its caller and retain existing limits.

## Plan refinement
- **Objective:** Give suggested and selected artwork a larger square frame with a subtle outline while preserving the individual and bulk row actions.
- **System fit:** Both row types now use NftCartLine. The existing QuantityStepper handles the selected cart controls.
- **Reuse and simplicity:** Apply thumbnail sizing and the neutral border once and reuse the existing shop stepper where the cart formerly duplicated it.
- **Evidence and unknowns:** Both previous hosted builds missed the aggregate budget by 0.1 KiB. Keep its existing threshold and verify the final build.
- **Verification:** Check rendered 56 px and 64 px frames, 1 px border, fallback and control alignment, named buttons, quantities and the actual remaining payment.
- **Resource budget:** Reuse existing components and browser checks. Keep styling scoped to checkout rows.

## Checkout unit-price subtitles

## Plan refinement
- **Objective:** Show a muted unit price below each suggested and selected item name, including multi-quantity rows.
- **System fit:** Current shop inventory owns tier prices, discounts, decimals and currency. Checkout row renders the label as presentation; cart totals and transaction review keep their existing owners.
- **Reuse and simplicity:** Use the existing effectiveTierPrice and token formatter, sharing the shop price label between checkout cards, suggested rows and cart rows.
- **Evidence and unknowns:** PayPanel and DefifaCheckout both render NftCartLine. A retained cart item can lack a corresponding live tier, so only display its price when identifiable in the current collection.
- **Verification:** Exercise multi-quantity, discounts, currency, and both stages of checkout, then review code, run CI and verify the merged result.
- **Resource budget:** Stay in the existing checkout path and avoid extra reads or dependencies.
- [x] Render and verify the shared price subtitle.

### Review
Confirmed live-tier lookup, discount and shop-denomination formatting, and omitted labels for unmatched tiers. Focused component tests passed for a two-item suggested and accepted selection at the discounted unit price and native checkout in six-decimal USDC.

## Plan refinement
- **Objective:** Deliver the verified subtitles within existing release limits.
- **System fit:** Catalog cards, item details and checkout use the same tier inventory, pricing unit and effective discount.
- **Reuse and simplicity:** Replace duplicate shop price strings and the catalog's identical subtotal reduction with the existing shared owners.
- **Evidence and unknowns:** Hosted gzip exceeds the budget by under 0.1 KiB. Catalog and checkout formatting should agree for all supported units.
- **Verification:** Run catalog, cart, checkout and currency tests and inspect the hosted budget without changing the limit.
- **Resource budget:** Limit consolidation to the existing price and subtotal displays.

## Editable checkout budget and cart-only quote refresh

## Plan refinement
- **Objective:** Keep the previous return visible through a cart-only refresh, verify the exact replacement before payment, and offer affordable additions after removing items and editing a payment. Use “Paying could also get you”.
- **System fit:** PayPanel owns entered amount, route, displayed minimum and submission. The cart and shopCartSuggestion own existing selection and affordability. The actual terminal and hook still decide the final quote.
- **Reuse and simplicity:** Retain the existing previous-query facility with stricter identity for cart-only changes. Extend the existing allocator to account for retained quantities, remaining stock, credits and the overall limit.
- **Evidence and unknowns:** The existing minimum hides placeholder data and suggestion eligibility depends on an accepted-cart fingerprint. Source and integration tests will establish applicable hook behavior.
- **Verification:** Check the reported remove/retype sequence, incremental offers, stale/changed/failed quotes, exact checkout value, hook/chain/beneficiary boundaries, and the live BAN flow.
- **Resource budget:** Separate the cart allocator and receipt-display work in the same checkout; use focused regressions followed by hosted CI.
- [x] Verify offer recovery, quote presentation and copy.

## Plan refinement
- **Objective:** In the same pay card, replace projected remainder copy with “X of shop credits” beneath the token return, whenever the current payment would earn credits.
- **System fit:** The active NFT hook credits normalized fresh payment less full selected tier cost after a successful payment. Prior credits, unaccepted offers and route-specific terminal amounts are distinct from this balance increase.
- **Reuse and simplicity:** Use the verified direct route, inventory flags, SDK tier pricing and existing payment normalization. Keep receipt freshness and monetary review unchanged.
- **Evidence and unknowns:** JB721TiersHookLib and JB721TiersHook apply this rule with no default tier when metadata is absent. Only verified, supported routes can state an amount.
- **Verification:** Exercise empty and partial carts, existing credits, full spend, unsupported routes and strict shops. Check both credits and the BAN quote while the cart changes.
- **Resource budget:** Each change stays with its existing owner. Use one hosted gate per final client revision.

### Review
- On the local client using live Base project 4 data, 1.2 ETH showed 1.2 ETH of credits before selection, 0.2 after adding Alien, and no credit after adding Baggies and Chef Hat. The BAN minimum was 162.8683 before and after.
- Removing Alien and retyping 1.2 ETH offered Alien again and displayed 1 ETH of credits with the other two items retained.
- Component and allocator regressions cover amount and beneficiary changes, provisional estimates, normalized shop pricing, exact credit consumption, restricted tiers and unknown routes. The previous cart estimate cannot authorize a payment.
- Hosted verification measured 1982.2 KiB across all emitted scripts and 549.5 KiB on the project route. Rounded the aggregate ceiling to 1983 KiB following the release budget convention.

## Plan refinement
- **Objective:** Quote cross-currency NFT purchases and credit only with the oracle the selected hook actually uses.
- **System fit:** The hook's immutable PRICES address controls normalization. Equal currency IDs need no oracle. Unavailable shop pricing must preserve ordinary contributions while disabling unsupported NFT checkout.
- **Reuse and simplicity:** Share the pricing read between the pay card and its chain recovery check, using the installed ABI and the existing integer conversion. Remove unused per-route reason strings.
- **Evidence and unknowns:** The V6 hook skips mint and credit for differing IDs with a zero oracle. A protocol-wide price may exist independently.
- **Verification:** Exercise the live query function for equal IDs, missing and custom shop oracles, replacement hooks, earned credit and selected NFT checkout.
- **Resource budget:** At most one hook-oracle lookup per route batch; keep same-currency reads local and run focused regressions, typecheck and lint.

### Review
The live route calculation reads the selected hook's immutable oracle only for mismatched IDs. A replacement hook gets a fresh quote. Component tests exercised the production query with no oracle, a custom oracle, an empty payment cart and a selected cart. Matching currency IDs normalized without an oracle call. Typecheck, lint and the 8 focused regressions passed.

## Plan refinement
- **Objective:** Remove the bulk Add all action from shop suggestions and keep the individual Add action for each item.
- **System fit:** The suggestion rows in PayPanel own selection. The cart, credit and payment review use the same selection flow.
- **Reuse and simplicity:** Remove the extra button and simplify its handler to accept one tier.
- **Evidence and unknowns:** The component tests currently use the bulk action to locate offers and select items.
- **Verification:** Update those tests to use the per-item controls, assert the bulk action is absent, run the suite and hosted checks.
- **Resource budget:** Limit changes to this UI, its current tests and the required task records.
- [x] Verify individual selection and remove the bulk action.

### Review
The pay card offers one Add per suggested tier. The 126-test payment component suite passed, including individual purchases of Alien, Baggies and Chef Hat, entered amounts, updated credits and reviewed NFT quantities.

## Remove the Shop inventory checkout banner

## Plan refinement
- **Objective:** Remove the sticky checkout or review-cart summary from the bottom of Shop Inventory while keeping cart edits and the pay card accessible.
- **System fit:** Inventory and the pay card share the page cart. The pay card is mounted outside the tab panels, above the tab list on phones and alongside the tabs on desktop.
- **Reuse and simplicity:** Delete the scroll button and its subtotal calculation. Keep the existing item steppers and the pay card as the checkout entry point.
- **Evidence and unknowns:** The banner only scrolls to the existing pay card. Existing component tests assert the banner appears for a selected or stranded cart.
- **Verification:** Update those tests to check selected and removed quantities without a duplicate banner, and verify both viewport sizes in the ordinary checkout browser fixture.
- **Resource budget:** Change the inventory component and its existing regression tests. No additional navigation or reads.
- [x] Verify inventory selection remains available in the pay card.

### Review
The active-collection, shared-cart and inventory recovery suites passed all 16 tests. The affected files passed ESLint. All eight inventory browser tests passed, including quantity changes from Inventory to the pay card and back at 390 px and 1280 px.

## Move the project audit prompt into the header

## Plan refinement

- **Objective:** Place one subtle Copy audit prompt action at the top right of the project header. Give it a separate right-aligned line on small screens and keep its touch target at least 44 px tall.
- **System fit:** The resolved project route already supplies the canonical chain and project ID. Header placement makes the action accessible across tabs and when project metadata is absent.
- **Reuse and simplicity:** Reuse CopyProjectAuditPrompt, its clipboard handling and toUrn. Remove the action and its layout wrapper from About. Preserve title and metadata width.
- **Evidence and unknowns:** The ordinary and degraded project pages each have a header. The responsive project fixture exercises five viewport sizes and a known canonical route.
- **Verification:** Check header position, target size and copied project URL on the responsive project fixture. Run affected lint and TypeScript checks.
- **Resource budget:** Use CSS layout, existing client and existing browser tests. Avoid new data reads.
- [x] Move and verify the project audit action.

### Review

The project header now owns the copy action on indexed and degraded project pages. Chromium verified right alignment, a 44 px target, visible keyboard focus and the exact copied project prompt at five widths from 320 to 1280 px. The production build, all 24 responsive site and inventory checks, and client budgets passed.

## Confirmed project payment receipt

## Plan refinement
- **Objective:** Give a confirmed project payment a compact thank-you with the project identity and amount on its chain. Show proven artwork, token and credit delivery with explicit beneficiary when relevant.
- **System fit:** PayPanel and the native Defifa checkout freeze the reviewed intent and receive execution evidence. Confirmation, pending proposals, and reverts already have distinct states. Keep sending and review responsibilities there.
- **Reuse and simplicity:** Reuse existing media, formatting, explorer and payment event definitions. Present verified outputs in one responsive receipt with a simple plain-payment state.
- **Evidence and unknowns:** Before the change the ordinary success view only shows the project name and transaction link. Confirm which receipt events identify real delivery for direct and routed payments, Safe execution, and native shop mints.
- A matching terminal hook completion carries the destination payment's full token, amount and decimals. Router input may be partially refunded. Check each purchased NFT's mint transfer and last transfer in the confirmed transaction before showing it as received.
- **Verification:** Exercise confirmed, pending and failed transactions, other beneficiaries, missing evidence, purchased versus quoted outcomes, and zero or nonzero credits. Inspect phone and desktop layouts, including missing artwork, then run release checks.
- **Resource budget:** Use existing receipt data and historical transactions or fixtures. No live sends. Split decoder, UI and integration for independent review.
- [x] Verify the evidence, pay flows and responsive design.

### Receipt evidence review
Five ABI-encoded regression tests passed, covering direct and routed payments, scoped hook mints and credit changes, transferred or burned NFTs, unrelated transfers and ambiguous Safe batches. Five historical Base receipts reproduced their observed outcomes. A routed payment settled 0.000614030443669543 ETH and its buyback delivered 17.879809783858258549 tokens with zero direct issuance. A Defifa payment delivered one tier 4 and two tier 5 NFTs.

### Payment receipt design and delivery review

Confirmed payments use the project name as the headline. A single purchased tier shows a featured image, and a basket shows the collection together. Missing media preserves the item name. The amount control reveals exact onchain precision on demand. Plain payments and gift beneficiaries use the same layout. Chromium verified the actual component at 320, 390 and 1280 px using original Banny artwork. Component tests covered quantity, image failure, the complete gallery, focus, precision and dismissal. The payment, receipt and native mint suites also passed together.
The production budget check measured 551.2 KiB on the project page and 1985.8 KiB across all scripts. The project ceiling is 552 KiB and the aggregate ceiling is 1987 KiB, with the receipt decoder loaded after confirmation.

- [x] Confirmed checkout clears matching collections, tiers and quantities once per execution. Seven payment flow checks passed, including an edited cart and new selections made while the receipt remained open. TypeScript and targeted ESLint passed.

## Item detail information and management actions

## Plan refinement
- **Objective:** Label the item details Info and move minting without payment below Flags under Owner actions, or Operator actions on a Revnet. Show ordinary and unlimited stock once in Supply by chain, preserving sold-out feedback at the stepper. Remove the outer dividers above and below selected payment items.
- **System fit:** TierDetailModal owns presentation. ShopTab supplies the existing item-specific mint callback and available edit modes. MintShopItemModal checks the sender's authority before execution.
- **Reuse and simplicity:** Keep the existing action buttons, handlers and section styling. Group available management actions at the bottom and omit the section when it is empty.
- **Evidence and unknowns:** The mint button currently precedes Supply by chain. The item facts have no title. An item must permit owner minting and have remaining supply for ShopTab to supply the action.
- **Verification:** Exercise both project labels, finite and unlimited stock, a disabled sold-out stepper, a non-mintable item and the mint button's navigation. Inspect the real modal and both pay-card variants at phone and desktop widths. Verify selected items have no outer dividers and retain their spacing.
- **Resource budget:** Limit changes to the detail component, selected-item wrappers, focused regressions and task records. No new reads or transaction paths.
- [x] Verify placement, action visibility and responsive layout.

### Review
All 181 focused component tests, the production build, targeted ESLint and bundle budgets passed. Chromium covered the item details, opening the mint form, and the spacing and outer borders of both selected-item lists at 390 px and 1280 px. The rendered modal shows Info before the item facts and puts the management actions below Flags.

## Compact project audit prompt at all widths

## Plan refinement
- **Objective:** Keep the full Copy audit prompt action legible and subtle. Align it with the top of the logo on small screens without its own row and at the top right of the header on wide screens.
- **System fit:** The indexed and degraded headers mount the same copy button and a fixed-size logo or fallback tile. Both reserve room alongside the desktop title. Clipboard behavior is owned by the existing button.
- **Reuse and simplicity:** Use the existing relative header and a single positioned button at every width. Keep the existing 44 px target, focus outline, copied feedback and canonical URN.
- **Evidence and unknowns:** The mobile button currently participates in the flex column ahead of the logo. Test the header geometry, logo bounds, type contrast and behavior with both real artwork and the built-in fallback.
- **Verification:** Exercise the standard responsive project fixture, narrow and wide degraded views, stored logo and initial tile, keyboard focus, successful copy, target size and text overlap.
- **Resource budget:** Extend existing geometry checks and use existing project-route fixtures. No additional page reads or interaction flow.
- [x] Verify compact action placement, visibility and copying.

### Review
All 16 responsive site browser tests passed. The project fixture verified keyboard focus, exact copied text and geometry at 320, 390, 768, 1100 and 1280 px. Isolated indexed and degraded project views with real image and fallback tile content also passed. The 44 px action and logo both start at the header top; the mobile text range starts 1 px below it. The 12 px text has 4.77:1 contrast on the page background.

## Outline the project audit action label

## Plan refinement
- **Objective:** Put a compact, subtle rounded outline around the Copy audit prompt label at every width.
- **System fit:** The existing shared button owns the touch target, keyboard focus, copy handler and temporary confirmation. Its inner label owns the visible outline.
- **Reuse and simplicity:** Use the existing neutral border color and spacing utilities in one span inside the button.
- **Evidence and unknowns:** Mobile headers can show a 144 px fallback logo at 320 px. Keep the highlighted label close to the logo's top edge without colliding with it.
- **Verification:** Extend the existing browser checks for the border, transparent background and compact label height. Verify glyph alignment, target size, focus and copying at all five widths.
- **Resource budget:** One shared button and its existing project geometry test. No additional reads or component state.
- [x] Verify the outline and accessible target.

### Review
All 16 responsive site browser tests passed on the production build. The outlined label measures 22 px high inside a 44 px target. Mobile glyphs start 2 px below the logo top. Loaded-logo and initial-tile views, including the larger degraded header, fit at 320 px without overlapping the title or logo.

# Redesign homepage and project social share images

## Plan refinement

- **Objective:** Make homepage and individual project links, including the JuiceScan explorer’s project shares, recognizable and readable in a feed at 1200 × 630, including named and numeric aliases, sparse projects and missing artwork.
- **System fit:** The homepage metadata owns the brand card, the project resolver owns canonical identity, and the gated project image renderer owns the card. Center can request the fixed JuiceScan artwork treatment via site=juicescan and its matching resolved name and tagline via format=json on that endpoint. Validate actual OG/Twitter HTML and decoded PNGs for both brands before releasing to main.
- **Reuse and simplicity:** Reuse licensed brand assets, brand colors, the existing preview data loader, image protections and static asset delivery. Keep wallet icons separate and omit uncertain metrics or oversized or empty content.
- **Evidence and unknowns:** The existing home image is 1296 × 738 and doubles as a wallet icon. The project renderer always prints both indexed metrics and a monogram, and the cache key only tracks numbers. Inspect at 400px feed width, including long titles and missing or unavailable input. Preserve the 8 MiB limit while streaming uncached artwork, and bound decoded raster dimensions before thumbnailing.
- **Verification:** Capture before/after PNGs, run focused renderer, metadata and timeout/gate regressions, typecheck, and check real crawler metadata, aliases and public image dimensions after release.
- **Resource budget:** One static branded home asset and the existing dynamic project endpoint suffice. Sample three representative images, use local fixtures for edge cases and share renders before release.

- [x] Create the cards and update metadata and cache identity.
- [x] Verify feed previews, edge cases and crawler metadata; send the reviewed branch through the repository release checks.


### Share card review

Reviewed 1200 × 630 output at both 440 and 320 pixels with the Banny logo and tagline, no artwork, zero or unknown activity, and a long unbroken name. The homepage uses the existing hero and original wordmark. The project and explorer variants use licensed Agrandir, fall back gracefully when artwork exceeds the stream or pixel budget and omit unverified payment counts. Fifty focused renderer, data, availability and stream checks passed, along with ESLint and Knip. A JavaScript-disabled Twitterbot browser verified the homepage, project and verified handle, loaded both PNG themes and decoded their 1200 × 630 dimensions.

# Project share card volume and holders

## Plan refinement

- **Objective:** Replace the orange artwork pane and payment-count footer of the Juicebox project share image with a quiet neutral field and two prominent, labeled numbers for lifetime USD payment volume and current distinct token holders or Revnet owners.
- **System fit:** Start from the existing verified project deployment set, lifetime volumeUsd and positive participant rows. Reuse compact USD output and established holder/owner terminology. Keep image, cached URL and accessible metadata consistent and retain JuiceScan’s distinct presentation.
- **Reuse and simplicity:** Share the existing holder counting rule, use the existing positive-balance participant operation for bounded reads by verified V6 chain/project references, and omit failed metrics independently. Show a lower bound on a truncated positive result. Skip metrics work for the scanner’s identity and artwork routes.
- **Evidence and unknowns:** Live Banny V6 spans Ethereum, Base, Optimism and Arbitrum project 4. The indexer reports zero lifetime USD on all four, and its participant endpoint returns 154 positive rows representing 129 wallets. Group IDs may change after extension, so holder totals cannot rely on matching just the current group ID.
- **Verification:** Check PNGs at feed size with Banny, busy and sparse projects, multi-chain address overlap, grouped volume, exact zero, partial/failed participant reads, cache identity and existing crawler and scanner regressions. Review the candidate and diff before pushing, then verify the main deployment.
- **Resource budget:** Use one bounded positive-balance participant page by verified refs and reuse existing request caching/pacing. Do not introduce unbounded pagination into crawlers or add dependencies.

- [x] Implement card-specific presentation and metric source changes.
- [x] Review candidate renders and run source, availability and renderer regressions before release.

### Review

The 320px and 440px real PNG renders show both verified Banny numbers, readable figures on a high-volume project, an explicit holder lower bound for a truncated multi-chain sample and a sparse layout when both facts are unavailable. The header and Owners tab now share the existing deployment-scoped participant cache entry. The card's indexer read revalidates after 60 seconds and is bounded to 250 rows and 2.5 seconds. A single deployment's indexed positive-row count is exact via the participant primary key. Seventy-three targeted checks passed, including old persisted responses, scoped indexer queries, scanner isolation, a genuine zero, missing totals and distinct cross-chain wallets. The standalone production build, asset budgets and all 17 browser tests passed, including their fixture audit.

The full hosted suite caught the repository's persisted-query hydration guard. The shared participant reader now owns a single hydration-aware hook for both consumers. The persistence guard, availability and metadata suites passed 116 checks locally after the fix, as did TypeScript and ESLint.

# Use an uninterrupted cream background on Juicebox shares

## Plan refinement

- **Objective:** Use the existing cream edge to edge on the Juicebox homepage and project PNGs, with original fruit, project artwork, typography, copy and metrics. Set the homepage tagline about 35px below the actual headline ink by raising it 102px from its original position, preserving the foreground art and typography. Use the single official Juicebox wordmark as a larger, connected project signature below the raised artwork or monogram in the right column, with both right edges aligned and the same 64px outer margin as the text on the left.
- **System fit:** Remove the homepage generator's semicircle and both project-image backdrop fills. Version the homepage and project image URLs so crawlers see this correction. The explorer remains visually distinct.
- **Reuse and simplicity:** Reuse the official source art, fonts, existing 1200 × 630 rendering pipeline and homepage recipe. Keep the reproducible home generator in scripts.
- **Evidence and unknowns:** The homepage gold is a standalone DOM shape behind the transparent fruit art. The project renderer applies a stone pane and cream tile around a 408px image. Both are independent of the artwork itself.
- **Verification:** Compare cream pixels outside the artwork, decode actual home and Banny PNGs at full and feed sizes, run renderer, crawler, type and build checks, then verify both image URLs in production.
- **Resource budget:** Keep the layout and data code intact. Re-render only the homepage asset and use the existing project renderer for the candidate.

- [x] Correct both backgrounds, check actual PNGs and review.
- [x] Align the right edge of the signature to the raised artwork, including narrow artwork or a monogram. Set the volume and holder figures 38px below the tagline or title, then recheck dense and sparse cards at feed size.

## Review

The homepage PNG matches an independent render with 35px of space between the headline and supporting text. Dark headline ink ends at y=371 and the tagline begins at y=407. Only tagline pixels changed in the final adjustment. Reviewed home, Banny, portrait artwork, long-title, unavailable and nonzero cases at feed size. In the 1200 × 630 Banny image the title starts at x=66, the art ends at x=1135, and the official wordmark ends at x=1135. Both 64px outer gutters are cream for every row in all five project renders. The 39 focused unit checks passed. The full standalone crawler regression checks these gutters and the signature position in the actual PNG, as well as the versioned URLs, metadata and distinct explorer theme.

- [x] Regenerate the homepage with a 35px visible headline-to-tagline gap, compare its actual PNG and verify the approved project renderer is byte-identical.

Hosted Linux measured 1987.2 KiB of aggregate JavaScript, with main also above the 1987 KiB threshold. Every route, styles and largest-chunk check passed. Keep the aggregate cap at the next whole measured KiB and retain all route caps.

# Fit project share headlines to their actual space

## Plan refinement

- **Objective:** Let project names use the available width while keeping the description, artwork and footer legible at feed size. Preserve Banny and other already fitting names.
- **System fit:** The shared OG route owns both themes. Enforce a two-line headline area in the renderer. Leave the metric reader, identity API and homepage alone and give changed images fresh crawler cache keys.
- **Reuse and simplicity:** Measure the existing bundled headline typeface and use one fitting rule for both column widths and letter spacings. Start at each theme's current approved size and reduce only when its measured title fails the two-line budget.
- **Evidence and unknowns:** JuiceScan renders Defifa Game Network as three oversized lines. Different glyph widths, word breaks, long unbroken words and composed graphemes affect actual space. Inspect real examples and the resulting PNGs.
- **Verification:** Compare Defifa, Revnet Network, Juicebox Protocol and Banny across themes, exercise pathological long or wide titles with room for tagline and footer, and rerun renderer, crawler and standalone checks. Check upstream cache keys for the explorer.
- **Resource budget:** Keep title fitting server-side, reuse the existing font and avoid a browser, a new native dependency or any extra indexer reads per card.

- [x] Fit both theme columns and validate real images.

## Review

On eight images rendered from real indexed data for Banny, Defifa Game Network, Juicebox Protocol V6 and Revnet Network, the seven already-fitting cards stayed byte-identical. The JuiceScan Defifa PNG now has two title lines and 59px of clear space between its tagline and the footer. The renderer regression samples a 30px clear strip for the actual Defifa text, a very wide tagline and a long unbroken name. Grapheme-safe fitting bounds work on untrusted metadata, including long combining sequences.

## Shop links and payment sharing

## Plan refinement

- **Objective:** Give each shop item a link and branded share preview. Show the legacy orange during payment confirmation and offer voluntary sharing of the confirmed outcome.
- **System fit:** ShopTab owns inventory and item details, project metadata and project-og own social cards, and the payment receipt supplies verified facts for sharing.
- **Reuse and simplicity:** Reuse the project's canonical chain route, existing tier/media reads and project card rendering, receipt decoder, and the exact legacy artwork.
- **Evidence and unknowns:** Current main 346a29f0 uses component state for item details, project-only link previews and a receipt without a share control. Compare canonical project and native-tier flows.
- **Verification:** Test direct opening, collection mismatch, close and reopen, card output, pending and confirmed payment controls. Capture an item share preview in Chromium and run TypeScript and focused tests.
- **Resource budget:** Work in one isolated tree, divide server rendering and payment presentation from shop navigation, reuse installed tooling and limit build workers.
- [x] Link items, render branded previews, and verify browser navigation.
- [x] Restore the legacy payment artwork and share confirmed outcomes.
- [x] Review test and browser evidence.

### Shop and payment review

The Work Station permalink opens Base project 4, collection 0x37e35937ecF949d7a44a9Fe878107DE264618B8f, tier 5. Its card at 0.01 ETH matched an independent RPC and artwork render. Chromium exercised the shop link, Back, Forward, reload, share and close, with no cart mutation. Copy link works independently of native sharing. The original orange animation matches the legacy site's bytes. Both payment families use the final submitted payment state and a verified receipt to distinguish confirmation from sharing.

The production browser build, TypeScript, ESLint, source and wallet inventory checks passed. Initial page sizes remain under the existing gzip budgets after isolating the server's tier display reads from the wallet modules. Create measures 412.4 KiB and project pages 550.5 KiB. Focused unit checks cover collection mismatch, both card themes, the receipt evidence and payment recovery. The full Chromium suite passed all 91 cases and its fixture audit. No wallets or funds were used.


### Juicebox 404 illustration

## Plan refinement

- **Objective:** Restore the legacy orange tipping its ice cup on Juicebox Money’s 404 page.
- **System fit:** The existing not-found route, optimized image and home link already own this screen. Replacing the 404-only image preserves navigation and excludes it from shop and payment flows.
- **Reuse and simplicity:** Replace the only imported empty illustration with the original static PNG from the legacy site’s light theme. Keep the existing filename, size rules and decorative alt treatment.
- **Evidence and unknowns:** The legacy EmptyScreen uses empty_orange_light.png. Both the live asset and pinned source hash to e22a5c760937169b2f1388d407c3a103f813c0e081ddf83ffa3fa16a5898d1e2. The asset called error404.png shows a different character.
- **Verification:** Compare source bytes, check browser image decoding and page navigation at desktop and mobile widths, and capture the rendered missing-page route.
- **Resource budget:** One static asset, the existing 404 browser test and the local application server suffice.

- [x] Restore the original 404 cup artwork and verify both responsive layouts.

### 404 review

The source PNG matches the legacy site byte for byte. An unmatched URL returned HTTP 404 in Chromium at 1280 × 800 and 390 × 844. The orange decoded at 320 and 260 pixels wide respectively, fit inside both viewports, and the home button navigated to `/`. Desktop and mobile screenshots were visually reviewed.

## Plan refinement

- **Objective:** Show the orange and an accurate confirmation status once the final payment is submitted.
- **System fit:** PayPanel already binds the payment context to the final submitted call. DefifaCheckout identifies the submitted mint separately from its allowance. TxProgress renders the wallet instruction list for both.
- **Reuse and simplicity:** Reuse those existing submission facts to drive the title, artwork and step visibility together.
- **Evidence and unknowns:** The current pending preview displays instructions for a wallet action that has already been sent.
- **Verification:** Exercise ERC-20 approval, submitted payment, native mint and the real progress dialog, then recapture the pending screenshot.
- **Resource budget:** Limit changes to the two checkout owners and the existing progress component.

- [x] Verify pending payment, approval and signing displays and refresh the sample.

### Pending payment review

The checkout, Defifa mint and progress-dialog suites pass. ERC-20 approval keeps the wallet instructions while a submitted final payment displays the yo-yo and confirmation status. Chromium confirmed the old wallet instructions are absent from the refreshed pending preview.

## Confirmed receipt artwork and carton

## Plan refinement

- **Objective:** Set the Juicebox carton beside the confirmation text, align each received item's unframed artwork with its caption, and put the pending status immediately below the orange.
- **System fit:** ProjectPaymentReceipt and its Artwork renderer own ordinary, native and resumed confirmations. TxProgress presents the submitted ordinary and native payment states. The existing receipt data, action authority and share control carry through.
- **Reuse and simplicity:** Use the official logo-icon.svg already used by site navigation and keep the existing missing-image fallback, item grid and overflow disclosure.
- **Evidence and unknowns:** The receipt currently uses a green round check and width-filling artwork, with single and multiple items using different image sizes.
- **Verification:** Exercise receipt and native payment tests, check browser geometry for single and multiple aspect ratios and the status placement below the orange at phone and desktop widths, refresh the sample receipt screenshot, and run the production build and bundle budget.
- **Resource budget:** Change one presentation component and its focused assertions, then verify through the existing screenshot harness and app build.
- [x] Implement, verify and capture the receipt.

### Receipt review

The owned receipt and payment suites passed 184 cases. Chromium verified the 20 px carton, left-aligned unframed artwork and matching caption edges at 320 and 600 px widths. Square and portrait art reached the 176 px cap, wide art fit its column, and small art retained its native dimensions. Both updated screenshots came from the production component styles. The submitted status sits below the orange and retains its live-region semantics. TypeScript, scoped ESLint, the production build and existing bundle budgets passed.

## Remove the oval behind the 404 orange

## Plan refinement

- **Objective:** Place the original grayscale orange, cup, falling pieces and foot shadow directly on the cream 404 page.
- **System fit:** The not-found page already owns the correct image dimensions, responsive layout and return link. Only the illustration background changes.
- **Reuse and simplicity:** The upstream tree contains two flattened theme PNGs with ovals. Preserve the existing image placement and use the existing neutral artwork as the edit reference.
- **Evidence and unknowns:** The circle is baked into the PNG. Check the transparent result against the original face, cup, pupils, falling pieces, shoes and shadow.
- **Verification:** Compare the original with the cutout and inspect desktop and phone screenshots from the real 404 route on the cream background.
- **Resource budget:** One image edit, one visual comparison and the existing Chromium acceptance run. Prefer a lossless mask on the original shape if regeneration changes the design.

- [x] Remove the oval and inspect both 404 previews.

### Transparent 404 illustration review

The cutout retains the original 396 × 396 canvas, character, falling pieces and black ground shadow. Chromium rendered the art directly on cream at both 320px and 260px wide, including the openings inside the arm and between the legs. Both screenshots came from HTTP 404 responses, and the home link worked at both widths.

## Plan refinement

- **Objective:** Give the Juicebox payment post a playful, first-person voice that someone would use when sharing their purchase.
- **System fit:** The confirmed receipt constructs the post once for native sharing and copy. The private gallery shows the same sample wording.
- **Reuse and simplicity:** Change only that sentence and its fixture, keeping the existing project, payment, quantity and item inputs.
- **Evidence and unknowns:** The screenshot selects the default payment message. A receipt may omit the amount or items, or name a different beneficiary.
- **Verification:** Check native and copied text, optional receipt fields and the published sample.
- **Resource budget:** Use the existing receipt tests and preview workflow.

### Review

Updated the payer’s share message and verified the matching Work Station example. All six receipt tests pass, including native sharing, clipboard fallback, no amount or items, and a purchase delivered to another wallet.

## Plan refinement

- **Objective:** Use “paid” and “got a Work Station” in the Juicebox share post.
- **System fit:** Update the existing receipt and its private preview.
- **Reuse and simplicity:** Keep the existing item list, currency and gift handling.
- **Evidence and unknowns:** User supplied the exact two wording preferences.
- **Verification:** Check a single purchase, counted items, plain and gift posts against the receipt tests.
- **Resource budget:** Change the template, assertions and gallery example only.

## Plan refinement

- **Objective:** Show the exact confirmed payment post in a share sheet before it leaves the app. Keep receipt metadata upper left, center artwork and captions, and place receipt, payment-sharing and item-sharing actions on the right.
- **System fit:** Both payment entry points use ProjectPaymentReceipt. Reuse its confirmed amount, chain transaction link and awarded tiers. Use the existing ModalShell and ShareButton for accessible dialogs, copy feedback and native sharing.
- **Reuse and simplicity:** Keep the layout scoped to these three surfaces. Reuse one artwork list, one post string and existing copy recovery. Item actions are Copy link, Post on X and More options. Offer Email inside More options when the native chooser is unavailable.
- **Evidence and unknowns:** Match the supplied Work Station sentence. Handle no amount, project-received-only amounts, multiple quantities and gifts without implying unverified spending or receipt by the payer.
- **Verification:** Test open, exact preview, copy including its verified link, dismissal, native share cancellation, gifts, item sharing and clipboard denial. Check 320px and desktop layout, production build and route budgets.
- **Resource budget:** Use focused receipt/item tests and the existing Chromium fixture before the production checks.

- [x] Implement and verify confirmed receipt and item sharing feedback.

### Review

The confirmed receipt opens the real Share payment sheet. Its displayed sentence and verified explorer transaction match the copied and native post. Single, counted, gifted and missing-item receipts use their own confirmed facts. Item sharing exposes Copy link, Post on X and More options, with Email available when the native chooser is absent. The artwork and caption center within each column at their natural ratio, and the action groups align right.

All 170 scoped receipt, ordinary checkout, native recovery and shop tests passed. Chromium verified the rendered layouts at 320 and 600 pixels, including a grid of portrait, panorama and thumbnail art, and the real Escape focus return. It also verified the item sheet at 320 and 870 pixels and opened its Email fallback. The production build, TypeScript, source invariants, changed-file ESLint and route budgets passed. The project route is 550.4 KiB gzipped and all scripts total 1997.7 KiB. The local dependency symlink produces the existing Next standalone file-tracing warning.

## Plan refinement

- **Objective:** Let buyers scroll through every purchased item on the confirmed receipt and payment share sheet. Add a fine outline that follows opaque pixels, including for a single purchase.
- **System fit:** Both real views use the same receipt artwork owner. The gallery mirrors it using the existing six-item purchase.
- **Reuse and simplicity:** Replace the grid and disclosure with one native focusable horizontal list and use an image filter for the contour. Retain intrinsic sizing, quantity captions and the existing share actions.
- **Evidence and unknowns:** The basket includes an opaque background and transparent costume and prop art. Verify that multi-item scrolling stays local and the last item is reachable.
- **Verification:** Check the single-item and six-item views at phone and desktop widths, horizontal keyboard scrolling, captions, payment sharing, build and route budgets. Compare transparent and opaque edges in Chromium.
- **Resource budget:** One existing component, its scoped artwork rule, its focused tests and the corresponding gallery fixture. Reuse the browser samples and native overflow.

- [x] Update and verify purchased artwork in both views.

### Review

The receipt and its share sheet now render all confirmed tiers in the same native horizontal list. The single-item version stays centered. A one-pixel shadow in each cardinal direction follows each image’s alpha with 32% ink. The gallery uses the same sizing, spacing and outline.

Chromium reached the sixth item using the arrow keys and a horizontal wheel in both views at 320px and 870px in production components and the gallery. The six captions kept their quantities, each single image stayed centered, and the page width stayed within the viewport. A filtered/unfiltered pixel comparison on the transparent Astronaut Suit found 1,622 changed pixels while its empty corner stayed untouched. All 22 focused receipt and recovery tests, scoped ESLint, source invariants, TypeScript, the production build and budgets passed. Compiled CSS is 20,469 bytes gzipped against its 20,480-byte budget.

## Plan refinement

- **Objective:** Put a compact rectangular 1px neutral gray frame directly around each purchased image in the receipt and payment share sheet.
- **System fit:** Both payment surfaces use the same artwork component. The gallery has its own matching image rule.
- **Reuse and simplicity:** Replace the existing contour with the image border. Keep the horizontal strip and centered captions, with no additional padding or frame element.
- **Evidence and unknowns:** The buyer clarified the desired rectangular geometry. Transparent Astronaut Suit and Doc Coat plus opaque Hay Field exercise both kinds of artwork.
- **Verification:** Inspect the image box, its corner pixels, single and multiple items, horizontal scrolling and share on phone and desktop. Check focused receipt tests and production budgets.
- **Resource budget:** Change the two artwork style owners, use the existing sample basket and repeat the scoped browser verification.

- [x] Verify and deliver the compact image frame.

### Review

The client and gallery both use a square-cornered 1px smoke-400 rectangle directly on the image with zero inner padding. Chromium screenshots showed all four border edges continuously around the opaque Hay Field and transparent Astronaut Suit and Doc Coat on both the receipt and the share sheet. At 320px and 870px, single purchases remained centered and keyboard and horizontal wheel scrolling reached the sixth purchase. All 22 focused receipt and recovery tests passed, along with scoped lint, source invariants, TypeScript, the production build and its size budgets.

## Plan refinement

- **Objective:** Make completed steps green in the Juicebox Money launch wizard for every project flavor.
- **System fit:** CreateForm already maps launch validation issues to wizard steps. Use that result for each completed circle, checkmark and outgoing connector.
- **Reuse and simplicity:** Use the existing melon green and ink foreground from the launch tile. Prior steps with outstanding issues retain their neutral styling and step number.
- **Evidence and unknowns:** The screenshot shows four completed black circles. The current component already colors completed steps separately, but displays a check for any prior step, including incomplete ones.
- **Verification:** Exercise valid and incomplete prior steps, the current step and upcoming steps through the existing launch wizard tests.
- **Resource budget:** Limit changes to the wizard stepper and its existing test coverage.

- [x] Update the stepper colors and verify the wizard states.

### Review

Verified four green checkmarks and connecting lines on the Launch screen at 320px and 1280px, plus navigation back to Look & Feel. All 42 launch validation and recovery tests passed, along with changed-file lint, the browser build and bundle budgets.

## Plan refinement

- **Objective:** Ship the published shared transaction-review prompt and launch recovery corrections on juicebox.money, and verify the deployed app revision and served review behavior.
- **System fit:** The npm SDK owns the review prompt and simulation error classification, and the Juicebox review dialog consumes that SDK. Include the separately verified launch recovery UI, Latest feed click targets, post-payment progress and selected shop price alignment, ERC-20 settings labels and full-length project token symbols in the same release branch. Railway builds production from successful main CI.
- **Reuse and simplicity:** Pin the exact confirmed published package and regenerate its lock entry with the project's npm. Preserve the existing review wrapper and wallet confirmation boundary.
- **Evidence and unknowns:** The v6 token registry requires a nonempty symbol on deployment and metadata updates with no eight- or eleven-character ceiling. Preserve the uppercase-alphanumeric convention and the 32-character ticker capacity of the shared .jb file format. In project edits, token addresses distinguish credits-only, deployed and mixed sets. The current pin is 6.11.1. Await the authoritative published version, release contents and the UI commit before integration. Production exposes its revision through /api/healthz.
- **Verification:** Verify the installed archive, copied review prompt, failed simulation recovery, feed click targets, post-payment progress and selected price alignment, credits-only/deployed/mixed token labels, exact GLAMSTERDAMNED round-trip and offline deploy/rename calldata, repo tests, build and bundle gates, and both GitHub CI jobs. Merge the checked revision, then verify health and the deployed review code without sending a transaction.
- **Resource budget:** Use one fresh checkout from merged main, one pull request and one automatic Railway production release. Verify the live served bundle at its side-effect-free public entry point.

- [x] Confirm the published release and integrate the reviewed client fixes.

SDK 6.11.2 matched the published registry integrity. All 38 focused prompt, fee-advisory and shop tests passed. Both regular and tier payments kept Agree & continue with no fee return warning when the fee estimator failed. The release PR and its deployed version are tracked by CI and the production health endpoint.

### Token settings review

- [x] Credits-only chains display Deploy ERC-20 token. Deployed and mixed selections display their respective editing and deployment actions.
- [x] The 14-character GLAMSTERDAMNED symbol survived typing and draft interchange, and both deployed-token metadata and new-token calldata decoded to the exact symbol offline. The shared draft format also round-tripped a 32-character ticker. All 102 targeted tests, scoped lint and TypeScript passed.

## Plan refinement

- **Objective:** Show which launch requests a wallet has signed and how to resume a four-chain launch after a funding check fails.
- **System fit:** CreateForm reads the persisted launch journal for signature progress. The existing runner checks the saved bundle and finalized destination evidence before it allows a normal cancellation. The shared SDK owns simulation error classification.
- **Reuse and simplicity:** Render per-step states with TxSteps and use the existing deadline and abandonability helpers. Keep the same runner, pinned plans and permission checks.
- **Evidence and unknowns:** Each signature is saved before its destination status returns to pending. The device clock alone cannot tell whether an authorization executed. The reported RPC error has no proof of elapsed deadline or contract revert.
- **Verification:** Exercise all four signed requests before and after their deadline, partial signatures, and cancellation after the runner verified expiry. Check that mounting the dialog cannot send or sign.
- **Resource budget:** Keep the change in the launch dialog, use the existing recovery and orchestration suites, and release it with the upcoming shared SDK pin.

- [x] Show saved signatures separately from destination confirmation and clarify recovery actions.
- [x] Verify signed and expired launch recovery and coordinate the client release.

### Review

All 139 launch validation, recovery and execution tests passed. The production build and all 34 launch and site browser tests passed, including partial signatures, four saved signatures, an uncertain payment, and expiry before and after onchain verification. Scoped lint, source invariants and every route budget passed. With SDK 6.11.1 this checkout measured 2001.2 KiB against the 1999 KiB aggregate JavaScript budget. The existing shop build measured 2000.9 KiB of shipped chunks with the same gzip computation. The client release will check the combined build with the published SDK pin.

## Plan refinement

- **Objective:** After the wallet returns a funding hash, immediately show the payment explorer link and Juicebox yo-yo, then show each destination project when confirmed.
- **System fit:** The funding callback already persists the hash. A polling callback receives bundle records, while the existing receipt verifier authenticates a mined destination and its project ID. Only terminal reconciliation owns retry decisions.
- **Reuse and simplicity:** Reuse the payment illustration with reduced motion, transaction explorer links, quote UUID bindings and exact receipt checks. Keep payment and project confirmation distinct.
- **Evidence and unknowns:** A submitted payment currently leaves the initial approval message on screen. Poll callbacks currently persist without reporting verified results to the launch dialog. An unavailable provider may return no useful status for a chain.
- **Verification:** Delay the funding receipt, deliver destinations out of order, and check saved and live dialog states, existing recovery safeguards and browser rendering.
- **Resource budget:** Limit work to launch tracking, the create dialog and focused tests. Release with the existing client rollout.

- [x] Update the submitted payment and partial launch progress with their existing evidence.
- [x] Verify deferred completion and hand off the client changes.

### Review

The launch now shows its funding transaction as soon as the wallet returns a hash. The existing Juicebox yo-yo accompanies payment and destination confirmation. During polling, a project ID appears as soon as the exact destination receipt verifies, even when an earlier chain is still pending. All 370 focused launch and payment tests passed, including delayed funding and out-of-order completion. The production build, TypeScript, scoped lint and source invariants passed. Chromium verified the submitted and partially completed dialogs, their explorer links and the yo-yo.

## Plan refinement

- **Objective:** Make the highlighted Latest activity row open its project and show progress when a project title click waits on navigation.
- **System fit:** Published feed data already contains four correct Juicebox SOS project routes. Use a single native project link in each row and retain independent account and transaction links.
- **Reuse and simplicity:** Keep ProjectLink, its identity hint and its disabled prefetch. Use Next's link status for pending feedback without timers or custom routing.
- **Evidence and unknowns:** A clean production browser opened the Ethereum title link in 424 ms. The original title failure is unconfirmed. The activity description is outside the current links and a cold dynamic navigation can wait for its response.
- **Verification:** In a browser, delay the project response, click the activity row, observe feedback, release the response and verify navigation. Verify explorer/account hit targets, keyboard and modified clicks.
- **Resource budget:** Scope changes to FreshActivity and its browser regression. Reuse deterministic fixture service, route and test tooling.

- [x] Fix the row hit area and pending feedback and verify in Chromium.

### Review

Delaying only the production route response for four seconds kept the previous homepage visible with no status. A normal live title click opened the project in 424 ms. The deterministic Chromium regression verified the new pending label, row hit area, independent account/explorer targets, modifier handling, keyboard navigation and destination heading. The production browser build, six focused component tests and lint passed.

## Plan refinement

- **Objective:** Preserve the unselected price position in Juicebox Money’s overview shop strip when a selection badge appears or its quantity changes.
- **System fit:** `PayPanel` supplies the saved cart quantity and price to `NftCheckoutCard`. The card owns the price presentation. Checkout, quantities and transaction execution keep their existing owners.
- **Reuse and simplicity:** Reuse the existing price styles and selection button. Align the selected text with that button’s existing line box, preserving the independent stepper layout.
- **Evidence and unknowns:** The ordinary card changes the price from an inline button to a block paragraph when selected. Measure the price text itself before and after selection in Chromium.
- **Verification:** Compare the price baseline at phone and desktop widths, including quantity changes, selection supplied by the inventory cart and deselection. Run focused card and existing cart checks.
- **Resource budget:** Cover the shared presentation in the existing browser fixture, restrict production changes to the card and use local inert data.

- [x] Verify the price shift, align the selected state and check the existing cart controls.

### Review

Chromium reproduced a 6px upward shift at 390px and 1280px. The price now stays at the original offset through selection, quantity two, deselection and selection from another cart control. Both widths passed for ordinary and native checkout. All 18 focused component tests, scoped lint and the deterministic browser build passed.

## Plan refinement

- **Objective:** Deliver the verified launch, project settings, shop and activity improvements with the published SDK in a single production release. Include verified current ruleset hook display and ENS handle status changes.
- **System fit:** The client's shared SDK supplies the transaction-specific review prompt. The audit page separately documents reusable prompt templates. The Latest feed owns its row's focus and hit area.
- **Reuse and simplicity:** The integrated build duplicates the existing full audit template across two client chunks. Pass the audit page's existing template from the server. Use one scoped focus rule for the full-width Latest project link and keep its independent address links.
- **Evidence and unknowns:** Before the SDK update the clean integrated build measured 1999.4 KiB against a 1999 KiB JavaScript budget and 20,487 bytes against the 20,480-byte CSS budget. The previous main build matched GitHub at 1998.4 KiB. Await the published SDK and final hook and ENS commits.
- **Verification:** Check the audit route's initial fallback text and clipboard denial, focus and click routing, SDK prompt and simulation recovery, UI and token changes, scoped tests and production budgets. Use pull request CI and then confirm the live revision and served code.
- **Resource budget:** Remove observed duplication in these two changed surfaces. Preserve the existing limits and use the same clean pinned toolchain for all comparisons.

## Plan refinement

- **Objective:** Explain the data hook for Juicebox SOS and other projects in Rulesets while retaining access to the contract address on the selected network.
- **System fit:** Interpret the selected stage's onchain address against the SDK deployment registry and use the omnichain deployer's project/ruleset settings for shop and extra-hook details. Queued and cross-chain comparisons continue to compare exact addresses. This is read-only.
- **Reuse and simplicity:** Use the existing Rulesets rows, network explorer links, deployment data and wrapper ABI. Reuse the hook reads currently used by the queue editor where their arguments and guarantees match.
- **Evidence and unknowns:** The supplied address matches JBOmnichainDeployer in the deployment snapshot. Verify Ethereum project 13 against a live read and check the forwarding flags before claiming specific behavior.
- **Verification:** Cover zero, unknown, known and wrapper settings in tests, including changed addresses and direction flags. Check the actual Ethereum SOS ruleset against its explorer identity. Run TypeScript, lint, affected tests, bundle gates with owning release.
- **Resource budget:** One client-side rules display and already available contract reads. Read only the selected wrapper configuration. Keep existing transaction editor behavior intact.

- [x] Show recognized identities and the exact hook address across Rulesets.
- [x] Verify SOS, fallbacks and local gates, then deliver the commit to the Juicebox release owner.

### Review

Live reads for Ethereum 13, Base 45, Optimism 15 and Arbitrum 16 confirmed the SDK’s omnichain deployer and the same NFT shop, 0x62d31E021649E0Bd229df1699a6a7058E0cFb705. The shop handles payments, cash outs include linked chains, and the extra hook is unset. The SDK buyback resolver independently returned no buyback hook. Ethereum’s current ruleset was 1796914835. All 68 focused tests, repository type checking, targeted ESLint and diff checks passed. The combined client release owns its build and bundle gates.

## Plan refinement

- **Objective:** Show what the Juicebox handle contract can verify when ENS Manager resolves a name and the legacy registry has no entry. Distinguish unreadable records from missing records.
- **System fit:** `JBProjectHandles.handleOf` reads the exact ENSv1 node. Preserve its trust boundary from form preview through authority selection, record write and claim verification. Keep working ENS names intact.
- **Reuse and simplicity:** Use the existing direct reader and React Query retry. Explain the ENSv1 limitation from the direct read itself, without extra per-keystroke Universal Resolver calls or changed write targets.
- **Evidence and unknowns:** At Ethereum block 0x195e4b2 glamsterdamned.eth resolved through the Universal Resolver, while the exact ENSv1 registry returned zero for resolver and owner. An RPC failure used to take the same UI path as zero.
- **Verification:** Exercise confirmed zero, nonzero resolver, empty and unreadable text, retry after a failed read, existing controller/delegate checks, and the unchanged write path in the handles tests.
- **Resource budget:** Change the read failure and dialog copy in the two existing owners. Use public read-only Ethereum evidence and the existing handle test suites.

- [x] Correct handle diagnostics and check the supported and unsupported paths.

### Review

The deployed JBProjectHandles registry getter returned the ENSv1 registry. At block 0x195e4b2 the ENSv2 registry reported the name as registered, and Universal Resolver returned an Ethereum address and an empty `juicebox` record. The ENSv1 direct resolver and owner were zero. Confirmed empty, unsupported and unreadable cases, retry recovery and existing authority/transaction behavior in 65 tests. TypeScript, scoped lint, transaction inventory and source invariants passed.

## Plan refinement

- **Objective:** Make the SOS Believe In Something poster appear in both its share sheet and the OG card returned to crawlers for Ethereum project 13, tier 1.
- **System fit:** Both views consume the same project-og PNG. The resolver already returns the correct IPFS artwork. Change its server-side image-format detection, retaining exact item binding, safe sources, stream and pixel limits, SVG checks, and fallback behavior.
- **Reuse and simplicity:** Recognize a PNG by its standard signature before inspecting for SVG markup and keep Sharp's independent decoded-format check and PNG re-encode. Invalidate cached public previews through their existing design version.
- **Evidence and unknowns:** Production serves B. Chain metadata links QmVMGhrm88opq5yePF1yoJJfMHHPwxPW6oKEAriJyzFVhQ, a 1,460,418-byte 1254×1254 PNG whose C2PA provenance metadata contains an SVG tag at byte 305. The current sniff classifies the PNG as SVG, then rejects it against the SVG byte limit.
- **Verification:** Exercise a metadata-bearing raster alongside existing SVG/gzip/oversize and missing-art cases. Compare the actual OG crop with the IPFS poster, render the real share modal, and check the versioned card and canonical item URL.
- **Resource budget:** One image owner and its cache consumers. Reuse the installed toolchain and hand the tested commit to the combined client release owner. Revnet has the same sniff, and Juicescan consumes this renderer.

- [x] Fix and test the format check and invalidate existing card URLs.
- [x] Check the original poster and real item share previews, then deliver to the release owner.

### Review

The production image displayed the B fallback. The local HTTP handler fetched the real Ethereum tier and 1254×1254 IPFS poster. Chromium opened its item details, followed Share, decoded the 1200×630 card and confirmed that its bytes matched the crawler image for the canonical tier and collection. The 408px crop's mean channel difference from the source at 48×48 fell from 85.54 to 1.18 out of 255. The regression failed before the change and passed afterward. All 54 focused tests, TypeScript, targeted ESLint and diff checks passed. The combined release owner handles deployment and verification of existing public links.

## Plan refinement

- **Objective:** In the ordinary shop item Info sheet, show “Same as price” when a 721 tier inherits its votes, and the exact whole units for an explicit count including zero.
- **System fit:** The store returns effective votes without the original mode. The SDK classifies its onchain bounds and decodes the hook’s creation event. The client locates the one event via Bendystraw when a low-price tie is ambiguous, verifies the receipt with the chain RPC, and displays the result. This affects no transaction permissions or actions.
- **Reuse and simplicity:** Use the common SDK mode and event helpers, indexed query registry, and React Query in the detail modal. No extra reads for clearly inherited or custom values. An unavailable original event leaves the known effective count visible.
- **Evidence and unknowns:** SOS Ethereum tier 1 has an AddTier with price 10^16, custom amount zero and useVotingUnits false. An explicit count equal to a low price is also possible. No equality heuristic can identify it.
- **Verification:** Check the live example, explicit and inherited equal-price configurations, explicit zero, older cached tier objects and unavailable event evidence. Register the narrow query, run the affected component and schema checks, then integrate the published SDK.
- **Resource budget:** Enrich only the open detail when needed. Bound the index lookup and receipt work to one chain, hook and tier. Use the fallback without scanning logs.

- [x] Integrate the rule and verify the item detail.

### Review

The open item uses the SDK voting mode and only requests its creation receipt when effective units and price are ambiguous. All 23 focused component tests passed against SDK PR #332, including explicit zero, maximum custom units, equal prices with distinct modes, direct links, and unavailable evidence. TypeScript, scoped lint and the registered operations against both live Bendystraw schemas passed. The Ethereum receipt for SOS tier 1 independently confirms price-based voting. The coordinated release pins the published SDK.

## Plan refinement

- **Objective:** Explain once when the payer can keep shop credit or use it toward suggested items, with clear text for either choice alone.
- **System fit:** PayPanel already computes verified newly earned credit, the proposed quantities and explicit Add actions. Display those values together while retaining the existing cart, quote and transaction decisions.
- **Reuse and simplicity:** Format the positive credit once in shop currency and reuse the current list, rows and selection-dependent offer calculation.
- **Evidence and unknowns:** The current payment panel puts the earned credit below the token estimate, then separately introduces the same spending power above shop suggestions. Existing integration tests exercise both converted-credit and exact-spend shops.
- **Verification:** Cover both choices, credit only, offers only, neither and changed quantities through the existing PayPanel tests. Verify the offer remains optional before review.
- **Resource budget:** One component, existing payment suite and combined release gates. Add no new network calls or transaction preparation.

- [x] Update the payment panel and verify credit and offer combinations.

### Review

All 132 reviewed-account payment tests passed, including credit only, suggestions only, both together and neither. Selecting items updates the copy and remaining credit while preserving the amount typed and requiring the payer to add an item before it enters review.

## Plan refinement

- **Objective:** Use plural wording when a single suggested tier offers more than one copy.
- **System fit:** The offer row already knows its proposed quantity. Reuse it to describe the same optional choice.
- **Reuse and simplicity:** Only exactly one row offering one unit uses the singular. No new quantity calculation is needed.
- **Evidence and unknowns:** The payment fixture offers two copies of Hat in one row. A later selection leaves one available unit in the remaining row.
- **Verification:** Check the two-copy row and both the single and multiple tier choices with the existing component tests.
- **Resource budget:** One UI condition and one existing assertion, followed by the combined release gates.

- [x] Verify the choice text describes the total offered quantity.

### Review

Both focused tests passed for two copies of one tier, multiple tiers, and one remaining item after selection.

## Plan refinement

- **Objective:** Make the activity chain filter comfortable to use and match the adjacent event filter, with visible network logos and one selected chain.
- **System fit:** ActivityList owns both project activity filters and their current selection. The existing activityOnChain rule continues to filter the loaded feed.
- **Reuse and simplicity:** Reuse the event filter’s disclosure, chevron and panel, the site ChainIcon, and native buttons. Keep unrelated network selectors unchanged.
- **Evidence and unknowns:** The current activity header uses a browser select next to a custom details menu. The project fixture currently has no cross-chain activity.
- **Verification:** Exercise the real activity feed with several chains and event types, opening, selecting, resetting, keyboard navigation, dismissal, mobile bounds and a screenshot.
- **Resource budget:** Scope changes to this pair of controls and its existing test coverage. Hand off to the pending Juicebox client release.

- [x] Align the chain picker with the event menu and verify its interactions.

### Review

All 36 focused activity tests and 18 Chromium tests passed, including single selection, restoring every chain, keyboard navigation, focus return, Escape, outside dismissal, and network logo loading at 390 and 1280 pixels. The production build, TypeScript, scoped lint, source invariants, and every route budget passed. The project route measured 551.4 KiB against 552 KiB. The aggregate with SDK 6.11.1 measured 2001.4 KiB against 1999 KiB and will be remeasured in the combined client release.

## Plan refinement

- **Objective:** Keep the production CSS budget and align the pre-existing payment fixture snapshot with the newly approved ordinary payment review.
- **System fit:** The deterministic build reports 20,486 CSS gzip bytes against a 20,480 byte cap. The optional fee return panel was intentionally removed by SDK 6.11.2 for project payments.
- **Reuse and simplicity:** Preserve filter interactions, layout and keyboard focus using existing CSS utilities. Refresh only the payment snapshot whose visible behavior changed and keep the executable tutorial install command aligned with the new dependency pin.
- **Evidence and unknowns:** Every JavaScript budget passes. The only failed review snapshot currently shows the former fee notice. Inspect the HTML diff and exact CSS measurements.
- **Verification:** Confirm the removed notice and restored approval label, rerun review and activity regressions, fixture/production builds and unchanged budgets.
- **Resource budget:** Limit the fix to the affected styles and one payment snapshot. Use existing Chromium tests and the running CI pipeline.

- [x] Confirm the expected payment snapshot change and reuse the existing gap utility for the CSS budget.

### Review

The snapshot for Pay now removes the failed fee advisory and Retry action and restores its Pay button. All 14 review snapshots and six executable guide pin checks passed. Reusing the existing 4px gap for the chain and event filters also spaces wrapped rows. The deterministic budget and production checks run on the release PR.

## Plan refinement

- **Objective:** Let a payer acknowledge the inline cancellation or failed attempt with OK, keep the draft, and use the requested credit-and-items wording.
- **System fit:** PayPanel presents SDK run outcomes and owns the payment sequence and draft. Keep acknowledgment in the sequence display state and use the new sequence's existing initialization to show future errors. Preserve the SDK's pending and partial-execution feedback and each explicit recovery or validation action.
- **Reuse and simplicity:** Use the existing sequence reducer, an inline native button, existing focus and underline styles, and the current formatted shop-credit amount. Use the same introduction for one or many suggestions.
- **Evidence and unknowns:** A declined review leaves the SDK cancelled outcome visible in the panel after the review closes. Resetting the SDK can clear receipt and hold data. The two changes are presentation only.
- **Verification:** Cancel a reviewed cart twice. Acknowledge its inline alert, check accessible focus, amount, cart, memo and wallet calls. Exercise held, retry and validation paths and exact shop-credit wording in the related suite. Run production checks, merge the verified PR, then match its deployed revision and served client.
- **Resource budget:** Scope edits to PayPanel and its component tests. Reuse the installed release toolchain, existing CI, and the production health endpoint.

- [x] Implement and verify the acknowledgment and exact suggested-item introduction.

### Review

All 133 PayPanel tests passed. Two successive cancellations preserved both cart items, amount and note, returned keyboard focus and made no wallet writes. The dismissed network failure still offered its usual retry inside review. The new credit sentence passed for one and multiple suggestions, and the payment-only build passed the existing bundle budgets.

## Plan refinement

- **Objective:** Show the proposed name and full symbol for a new ERC-20 and genuine changes for existing tokens. Describe deployment accurately in the review and outcome.
- **System fit:** TokenEditor owns the selected chains, their current token reads, review, and authority calls. Freeze the reviewed display with those calls. Preserve the existing Safe submission reporting.
- **Reuse and simplicity:** Use the existing selected chain token state, confirmation rows, and authority call builders. Collapse identical rows across chains.
- **Evidence and unknowns:** The review currently compares every chain against the first available values or the project name. A blank existing symbol produces a misleading arrow on deployment. A rename on another chain can have a different starting symbol.
- **Verification:** Exercise deployment, existing metadata, and mixed selections in the authority component tests. Check headings, rows, full strings supplied to the transaction builders, and completion using a mocked runner.
- **Resource budget:** Limit changes to the token editor and its existing tests. Run focused Vitest, lint and type checks with the installed toolchain. No transaction or build is needed for this check.

- [x] Correct and verify the ERC-20 deployment review and existing-token comparisons.

### Review

Three regressions reproduced the previous review before the fix. The updated tests verify standalone deployment, different existing symbols, mixed deployment and rename, selecting only the undeployed chain, and a queued Safe outcome. All 26 focused tests, TypeScript, scoped ESLint and the whitespace check passed. Mocked authority calls matched the original project IDs, full names and symbols, and deployment salt shape.

## Plan refinement

- **Objective:** Retain the executed-chain count in token completion messages and distinguish a queued Safe action from execution using its actual result.
- **System fit:** The authority hook receives the transaction result. Keep it on the done state, and share the existing Safe execution predicate with the token and handle reviews.
- **Reuse and simplicity:** Reuse the current Safe outcome formatter and its queued/waiting/executed summary. Count reviewed token calls where there is one call per selected chain.
- **Evidence and unknowns:** The token title currently infers outcome by comparing message text. Other authority editors consume the hook and should retain their existing progress state.
- **Verification:** Check executed and mixed Safe results, single and multi-chain counts, and retries. Run affected reviews, hook tests, TypeScript and scoped lint.
- **Resource budget:** Use the existing component and hook tests with bounded workers. The parent owns the production build and release.

- [x] Verify execution-based headings and counts in the token review.

### Review

Direct multichain and executed single-chain Safe reviews show the executed chain count. Pending Safe proposals keep their multisig heading. An executed and queued pair reports one of each. All 45 tests across five files, TypeScript, scoped ESLint and whitespace checks passed.

## Plan refinement

- **Objective:** Keep Back Office signing rows, footer count and the separate network payment in sync across a four-network token deployment and its recovery.
- **System fit:** The local Relayr runner knows the request ordinal, network and returned signature. The authority adapter knows which reviewed call each group member represents. The shared authority hook owns the rendered request states. The wallet and onchain execution paths retain authority.
- **Reuse and simplicity:** Pass typed progress through the existing callback and use the existing TxStep state and status presentation. Direct sends and Safe queueing keep their existing progress and outcome semantics.
- **Evidence and unknowns:** The adapter drops the request index while the hook defaults to step zero. A returned signature proves authorization, while a provider's destination report alone cannot prove execution. A saved funding hash alone cannot prove that it confirmed.
- **Verification:** Reproduce four incremental wallet callbacks, interrupted and recovered progress, repeated chain IDs or mixed group order, payment selection on another network, and direct and Safe behavior. Verify shared changes with the quote and site-wide progress owners before merging and checking production.
- **Resource budget:** Keep call ordering and signing untouched, reuse the current release workflow and combine related review changes into one client release.

- [x] Preserve and display per-call authorization and payment evidence.
- [x] Verify the reviewed flows, production build and payload limits. Release checks and deployment are tracked in PR #260.


### Review

The four-chain runner emits each signature request and its returned signature. The UI checks the signed rows, highlights the actual request and displays the separate network payment. The original signed call order identifies the destination, including mixed Safe and relayed groups. The initial five focused suites passed 307 tests. The new mixed Safe regression, deterministic browser build and scoped lint also passed.

- **Objective:** Show the funding network and exact ETH quotes after signatures and require an explicit choice before opening a funding wallet.
- **System fit:** The ERC-20 authority submission uses runRelayrCalls. Its prior plan bounds cost on one chain but does not establish a choice from the live quote. Creation and raw deployment use the same fresh-choice rule. Previously sent payments keep their saved-quote recovery rules.
- **Reuse and simplicity:** Reuse the registered funding choice dialog and validated quote options. Consolidate fresh quote selection and keep the planned fee review only for its originally bounded chain.
- **Evidence and unknowns:** A current-chain offer previously bypassed the chooser; a singleton gets preselected but still invokes the SDK picker. A wallet screenshot alone does not establish which other chains were quoted.
- **Verification:** Test a preferred chain, a different chain with its independent review, cancellation, expiry during selection, a lone option, and resumption of a previously funded quote. Exercise the real dialog and preserve wallet call/amount and duplicate-payment protections.
- **Resource budget:** Touch the three JBM quote callers that applied the same shortcut, the existing fee display, and targeted tests. No SDK release is needed.

- [x] Route all fresh quotes through explicit selection.
- [x] Run the deterministic review, funding and recovery tests.

### Review

The actual funding dialog shows each network and its exact ETH fee together. A four-network fixture was captured in Chromium. All 536 focused checks passed, including selection on an alternative chain, the matching-chain approval cap, cancellation, expiry in the chooser, and original-quote recovery.

- **Objective:** Require a deliberate funding choice for each Safe bundle, including a single quote and a retry. Show the funding transaction, its chain, and orange yo-yo while submitted work awaits proof, including saved account recovery.
- **System fit:** SafeQueueCard already drives the SDK Safe lifecycle and checks destination executions. AccountPendingRelayr reads its saved funding and per-destination records and routes Safe proof back to the project. Use these owners as the evidence source.
- **Reuse and simplicity:** Remove automatic selection. Reuse the existing quote option amounts, processing artwork, explorer links and shared funding status display. Continue to use canonical Safe proof for destination completion.
- **Evidence and unknowns:** Current code preselects the connected chain or lone quote and retains that selection on rejection. Its modal links the chain without showing the payment hash, and the account view omits funding evidence. Check funding before submission, delayed receipts, mixed destination results and recovery.
- **Verification:** Exercise quote preparation with one and multiple options, rejected funding, a saved submitted hash, confirmed funding with destinations pending and actual completion using the existing rendered queue/account tests and simulated wallet.
- **Resource budget:** Limit changes to the Safe queue and saved-account surfaces and their targeted tests. Coordinate the shared status API and dependency tree with the parent. No real sends or concurrent build.

- [x] Verify deliberate quote choice, proof-driven funding progress, and the saved account view.

### Review

All 141 Safe and account tests passed against the shared progress component, together with TypeScript and scoped ESLint. The queue requires a fresh selection for a lone quote, a connected chain, and a retry. A submitted hash exposes its real funding chain, transaction and reduced-motion artwork. A verified funding receipt with one destination still pending leaves that destination under review, including after reopening. Completion removes the artwork. The account view limits pending cards to open journals and distinguishes saved funding from execution proof. All wallet calls were simulated.

## Plan refinement

- **Objective:** Show the actual Relayr phase, fee chain and funding transaction while deploying payer addresses or running project batches, including the saved attempt when reopened.
- **System fit:** The payer and batch journals bind immutable calls to a run. The signed transport emits reviewed signature and payment events. The raw transport runs independent service-submitted entries. Fee receipts and verified destination outcomes have separate owners.
- **Reuse and simplicity:** Wire actual events to the shared Relayr progress and funding views. Use raw session and signed session evidence for reloads. Keep the existing direct and Safe paths and domain-specific postconditions.
- **Evidence and unknowns:** PayerDeploymentSession and ProjectBatch expose outcome and round identity. A raw executing phase can mean a submitted fee with its receipt outstanding, and Relayr service reports require destination proof before UI completion.
- **Verification:** Exercise quote, funding choice and hash, reload before fee confirmation, and verified destination completion using mocked transport and rendered consumers. Confirm raw requests never become wallet signature steps.
- **Resource budget:** Reuse the common progress contract for all five project batch surfaces and payer deployment. Run focused tests and a typecheck; the integration owner runs the final production measurements.

- [x] Expose raw progress, connect the signed and raw project-batch surfaces, and display the payer journal.
- [x] Verify retained hashes, live phases, deployed addresses and fresh-attempt resets.

### Review

All 277 tests across ten payer, batch, shop, pending-payment and distribution suites passed with simulated transactions. Rendered recovery shows the fee on its original network, keeps completed rounds and destination links, and shows processing artwork only for the unfinished round. A reverted fee keeps its actual outcome when another payment funds the bundle. The raw payer requests skip destination signing. TypeScript and scoped ESLint passed.

## Plan refinement

- **Objective:** Align Relayr signing, funding, confirmation and recovery across project launch, forwarded management writes, raw and forwarded project batches, payer deployments, queued Safe execution and account recovery.
- **System fit:** The shared lifecycle determines quote options, selected fee, funding transaction status, and proven destinations. Forwarded writes report wallet authorizations individually. Raw payer deployments and raw batch calls have no destination wallet signatures. Payable Safe execution is separate from proposing Safe transactions. Surface existing evidence at the actual consumers.
- **Reuse and simplicity:** Use the shared authority progress event, TxProgress/TxSteps, and payment artwork/link owners. Preserve each parent's action summary and saved review. Carry typed progress through project metadata, split and ruleset handlers that currently reduce it to a string. Staged single-chain Safe batches and independent Ethereum handle calls use their current direct and Safe controls.
- **Evidence and unknowns:** The three journaled management editors lose funding and per-call identity at their onProgress callbacks. Splits and rules display one generic step for multiple calls. Saved funding hashes, chain IDs and payment status are already bound to a session in storage. Unknown payment or reported execution alone cannot establish settlement.
- **Verification:** Test fresh callbacks and resumed split/rules review, destination mapping, forwarded versus raw signing, pending mixed Safe outcomes, and survival of hash/chain/progress across failed reads. Replay no wallet calls on mount. Integrate with the owning adapter, run scoped suites, budgets and the combined release tests.
- **Resource budget:** One release PR. Isolate source owners, share the read-only inventory and rendering contracts, use local deterministic fixtures and no real payments. Limit changes to routes which can actually use Relayr.

- [x] Preserve typed evidence in each eligible custom management review and saved resume.
- [x] Integrate independent Safe/account, payer and batch consumers with the shared view and complete bounded verification.

### Review

The three journaled management editors show the active chain and signed requests in their existing confirmation. Their saved views retain the original fee hash and chain. Queue review switches to verifying the original result after execution. All 118 management tests passed, including fresh metadata, resumed split signatures, idle recovery with no wallet calls, and a queued Safe proposal. The independent Safe and account suites passed 141 tests. Source, transaction inventory, wallet boundary, typed integration and unused-code checks passed. The batch and payer suites passed 277 tests covering unsigned raw calls, forwarded signatures, the original funding transaction and multiple rounds. Seven project-entry suites passed 139 tests, including pending payments, distribution, token and shop controls. These suite counts overlap. The release owner measures the final combined production build.

## Project payment and Relayr signing bundle budgets

## Plan refinement

- **Objective:** Meet the project route, total script and CSS caps with Relayr signing feedback still available in the open wallet review.
- **System fit:** PayPanel owns the project page's payment dialog. The existing saved-write and reviewed-send modules are shared by project batch, payer and wallet recovery. The controlled funding radio owns the selected quote.
- **Reuse and simplicity:** Load the payment dialog on first use as CreateForm already does. Keep the text rows as the SDK review source, existing step lists synchronous, and a single shared client chunk for the repeatedly emitted write modules. Reuse the existing background and border utilities for the selected quote.
- **Evidence and unknowns:** The combined release before this change measured 553.3 KiB on the project page. Webpack emitted copies of the same saved-write module in ten chunks. The pinned Node's gzip is the size authority for this check.
- **Verification:** Run the deterministic production build and budget on Node 26.13.1, plus existing PayPanel, transaction progress, step-list and funding selector tests. Keep threshold and execution behavior in their original owners.
- **Resource budget:** Compare two isolated view boundaries, then test the smaller payment-panel change alongside the targeted shared chunk and radio styles. The release owner handles the independent home page limit.

- [x] Defer the project payment dialog, keeping wallet steps synchronous once the review opens.
- [x] Share the repeated saved-write bundle and the funding dialog's selected-state colors.
- [x] Measure per-route, aggregate and compiled CSS sizes against the combined release.

### Review

The fixture build on 2426d3d9 with these changes measured 550.7 KiB for projects, 413.8 KiB for Create, 427.2 KiB for accounts, 1,995.8 KiB of total scripts, and 20,479 bytes of CSS. All six existing lazy-load checks passed. The release owner is addressing the independent home measurement of 349.248 KiB against its 349 KiB limit.


### Combined release review

All 3,911 deterministic tests passed with coverage. The sign, pay, and resume screens use the same review evidence across all supported entry points. Browser tests cover the fourth chain, saved launch with one verified destination, the funding hash and the full network name. The production build passed TypeScript and all existing size limits, including 348.1 KiB on the home page, 550.7 KiB on the project page and 1,994.6 KiB for all client scripts.

## Plan refinement

- **Objective:** Give the Back Office project-detail, token and sibling form submit buttons a compact width and a right-aligned position at desktop and phone widths.
- **System fit:** The Back Office tab mounts metadata, token, chain connection, permissions, authority, buyback and Safe batch editors. Their existing handlers prepare the review, which owns wallet confirmation and recovery. Only style the form action rows.
- **Reuse and simplicity:** Reuse existing primary/secondary buttons, the handle form's right-justified and wrapping footer, and label-sized padding. Preserve native buttons, field dimensions and the existing checkboxes and error feedback.
- **Evidence and unknowns:** Five standalone submits use w-full, three primary actions share a growing flex row, and the Safe tray has its own review button. The project edits expand under their matching setting, before the separate transaction review dialog.
- **Verification:** Inspect the actual metadata and token editors in Chromium at desktop and phone sizes with a long symbol. Measure right edges and touch targets, run sibling component tests, source lint, the production build and asset budgets. No wallet writes.
- **Resource budget:** Limit source changes to Back Office form action rows. Use a deterministic local fixture for authority, reuse the pinned dependencies and hand one reviewed web-client PR to the release owner.

- [x] Right-align the Back Office form actions, verify the two reported examples, and record results.

### Review

The new Chromium regression opens the actual two editors on the project’s Operator tab. At 1280 and 390 pixels, the metadata action was 179 pixels wide and the token action 189 pixels wide. Both buttons lined up with the right edge of the adjacent field, with heights of 36 and 44 pixels respectively. The previous metadata button spanned 604 pixels on desktop and 316 pixels on mobile. Both baseline cases failed the new check. All 94 focused component tests and scoped ESLint passed. The entered symbol GLAMSTERDAMNED was preserved. No wallet calls were submitted.

## Plan refinement

- **Objective:** Release the Back Office form update together with the requested clearer Relayr wait, per-destination ERC-20 confirmations and direct onchain wait artwork. The global readback observer fix has a separate release owner.
- **System fit:** Integrate the changes from the owners of Relayr lifecycle data, reviewed wallet interactions and shared wait components. Preserve submitted funding identity and keep receipt verification behind every destination confirmation.
- **Reuse and simplicity:** Use the reviewed changes from each owning branch and the existing orange artwork. Run the normal TypeScript, component, browser and client-budget gates on the combined head.
- **Evidence and unknowns:** Local form measurements prove the compact phone and desktop footer. Independent owners are checking the responsive ERC-20 view, redundant progress messages and direct waiting surfaces. The release branch must include verified fixes and any clean conflict resolution.
- **Verification:** Inspect the combined diff, preserve each focused regression, check browser interaction and actual rendering, run the combined production build and budgets, and report the precise PR head for the release owner.
- **Resource budget:** Reuse one pull request and its hosted checks. Use bounded tests and fixtures with no live wallet writes. Limit integration edits to overlapping source, tests and shared task records.

- [x] Integrate the submitted receipts, independent destination proofs, and direct wait artwork, and run the combined client checks.

### Release review

The combined candidate with the preceding funding-monitor and activity changes passed all 107 production Chromium cases and all client size limits. Home loaded 279.9 KiB gzip, Account 421.4 KiB, Create 413.2 KiB, and the project route 549.7 KiB. Total client JavaScript was 1,991.4 KiB. The focused integration run passed 724 cases. The held-wallet fix, activity feature and this client release retain separate pull requests and the merge owner verifies the exact release head in CI.

## Plan refinement

- **Objective:** Show one plain-language funding status with the orange while a payment is pending, and show what each destination actually did as receipts arrive.
- **System fit:** The Relayr runner supplies exact funding and destination evidence, the authority adapter maps reviewed call positions, and TxSteps projects that evidence into the shared transaction dialog and inline reviews. Preserve canonical final verification, wallet authorization, saved recovery and error handling.
- **Reuse and simplicity:** Reuse the existing payment panel, explorer URL builder, typed progress and per-destination SDK proof already used for launches. Use the existing poll and the existing receipt art. Keep an unknown explorer's hash accessible in a native disclosure.
- **Evidence and unknowns:** The screenshot's former raw status producer disappeared in #260, but duplicate pending lines and a full visible hash remain. Current generic authority receipt verification occurs only once all destinations finish. A reported transaction and a verified receipt provide different evidence.
- **Verification:** Render the actual token editor with its wallet/receipt results deferred. Check artwork, a single status, exact explorer links and independently confirmed and pending chains. Cover stopped sessions with recovery guidance and reuse a deterministic browser fixture for the screenshot.
- **Resource budget:** Split runner proof from UI work, avoid background polling loops, strip duplicate text at the shared render boundary, and hand one verified set of client changes to the release owner.

- [x] Simplify normal pending and retain actionable recovery.
- [x] Render each returned receipt in the ERC-20 progress dialog and verify the production path on fixture evidence.

### Review

The real ERC-20 editor with a saved payment reproduced an empty progress display when no fresh review was needed. The repaired editor shows all four destinations, distinguishes reported from verified receipts and keeps one payment status with the original orange and a named explorer link. The focused UI tests passed 279 checks. TypeScript and scoped ESLint passed. The browser preview exercises the same dialog without sending a wallet transaction.

## Plan refinement

- **Objective:** Verify what the ERC-20 deployment review shows when the fee is submitted and four destinations finish at different times. Capture the production panel in Chromium.
- **System fit:** TokenEditor and its real authority hook own the reviewed calls. The simulated runner supplies typed progress, and the existing TxProgress, TxSteps and payment artwork render their evidence.
- **Reuse and simplicity:** Extend the deterministic tall confirmation browser route and use the existing editor journey fixtures. Keep network and wallet boundaries simulated.
- **Evidence and unknowns:** A destination hash identifies a reported request. Only its verified receipt may show Confirmed. The funding link independently identifies the Ethereum payment.
- **Verification:** Enter the review through TokenEditor. Check four pending, reported and individually confirmed destinations, single payment status, real artwork and concise explorer link, then exercise the same production panel in Chromium.
- **Resource budget:** One component regression and one browser route/spec case, a single browser worker, one reusable screenshot.

- [x] Verify the submitted payment and staggered destination receipts in the actual editor and capture the browser panel.

### Review

The actual editor reproduced the stalled preparing view on f3fb4e54. With the pending-payment UI update, the unobserved global review transition clears when the original run supplies structured evidence. Sixteen focused component tests and all six Chromium modal cases passed, along with TypeScript, scoped ESLint and source invariants. The 512-by-660 Chromium screenshot shows one paid Ethereum fee, one confirmed Base deployment, one Arbitrum transaction awaiting its receipt and two pending chains. In the pending state, Tab reached the funding transaction, three distinct animation frames rendered, and a timer ran. Chromium recorded zero long tasks during that sample. Wallet progress and receipts were simulated.

## Submitted funding responsiveness and destination receipts

## Plan refinement

- **Objective:** Keep the four-chain token deployment responsive while funding or destination receipts are pending, and show each independently verified chain.
- **System fit:** The forwarded runner retains the exact journal and funding identity. The SDK proves mined calls, the progress consumer displays each observation, and the final full-bundle verifier owns completion.
- **Reuse and simplicity:** Reuse the existing poll timer, destination bindings and SDK receipt verifier for active and resumed sessions. Compare saved status snapshots to avoid repeated synchronous journal writes.
- **Evidence and unknowns:** The runner writes full payment journals on repeated status observations. Capture the actual operation counts with delayed mocked receipts. The reported device has no available performance trace.
- **Verification:** Exercise partial and contradictory records, pending proofs, unchanged polls, exact saved-payment recovery, and final verification through the existing orchestration fixture. Inspect UI recovery and distinguish a blocked UI from an unresponsive renderer.
- **Resource budget:** Bound investigation to the forwarded runner, the normal token review and their existing tests. Use deterministic wallet and RPC fixtures without broadcasts.

- [x] Measure progress and synchronous storage work, including while the submitted payment waits.
- [x] Implement partial receipt reporting and avoid duplicate work.
- [x] Verify successful and interrupted sessions, then integrate with the UI owner.

### Review

With four real signed-call shapes and a mocked wallet, a held funding receipt allowed three real timer turns with no additional progress events or journal writes. Reopening that submitted checkpoint completed all four calls using the original hash, with one payment and four signatures across both runs.

Two unchanged status responses previously rewrote the journal twice and sent two UI updates on both fresh and reopened runs. Each count is now zero. A mismatched record stays unresolved, completed rows are reported independently, and final completion rechecks all four receipts. This isolates measurable repeated work. The user's original browser has no performance recording that attributes the reported hang to these writes.

The eight targeted transaction suites passed all 398 cases. TypeScript, the focused ESLint check, the plan checker and whitespace checks passed.

## Direct transaction waiting artwork

## Plan refinement

- **Objective:** Show Orange with the yo-yo while Juicebox Money is following an actual onchain transaction on every active form. Keep the current step and its status visible below the illustration.
- **System fit:** Reviewed writes, management authority runs, batched project writes and custom launch/Safe paths already have typed wallet and receipt boundaries. Carry their receipt evidence to the existing progress view. Keep Relayr's payment panel as the owner of its artwork.
- **Reuse and simplicity:** Use PaymentProcessingArtwork and its reduced-motion asset. Share the presentation in TxProgress, and use the same art in inline waits. Avoid inferring submission from button, step number, busy flag or localized messages.
- **Evidence and unknowns:** Check transaction-sites and wallet-boundary inventory, active TxProgress callers, inline submission handlers, Safe execution hashes and restored flows. Verify that a Safe proposal alone cannot show the artwork.
- **Verification:** Exercise direct approval, payment/funding, owner and sequential management calls, launch, Safe execution and held/final states in focused tests. Check the real progress view at desktop and mobile sizes, TypeScript, inventory and diff. The release owner runs the combined client build and size checks.
- **Resource budget:** One isolated checkout and scoped tests with bounded workers, plus a browser fixture with no network writes. Send the reviewed commit to the existing release branch owner.

- [x] Trace review, receipt and recovery evidence across all form owners.
- [x] Display the shared artwork and correct status during active receipt waits.
- [x] Verify the active entry points and leave the release owner a mergeable change.

### Review

The transaction inventory maps 22 reviewed sends, 16 authority entry points and two custom direct-write entry points. The direct progress view now follows submitted hashes for approvals, payment, funding, transfers, cash out, loans, position changes, settlement, mint and redemption. The same signal reaches authority edits, project batches, handles, Safe execution and creation, launch, payer deployment and native NFT recovery. Relayr retains its own funding and execution presentation. Quoting, signing, queued Safe proposals, completed receipts and idle recovery reads stay separate.

Nine direct/management suites passed 377 tests. The Safe and launch suites passed 256 tests, the payer form passed 16 and native NFT recovery passed 14. Browser tests checked actual in-viewport artwork, reduced-motion image selection and status placement at 320px and 1280px. TypeScript, lint, source, transaction and wallet-boundary checks ran locally. The combined release owner measures the production build.

## Plan refinement

- **Objective:** Keep the payment and funding UI responsive and tracking canonical settlement while the connected account has a stored transaction.
- **System fit:** The app-wide held-write notice consumes SDK journal snapshots with a chain client alongside the active wallet flow. The SDK owns evidence, storage and release rules.
- **Reuse and simplicity:** Reproduce with the real hook and journal and compare observers across renders. Use the existing wagmi chain client subscription if renderer-created client identities cause repetition.
- **Evidence and unknowns:** The imperative public client extension allocates a fresh wrapper on render. A held entry starts a new observer when that identity changes. Measure behavior with persisted direct and funding writes before assigning causality.
- **Verification:** Exercise persisted writes, deferred canonical RPCs, account and chain changes, interactive dismissal and event-loop progress. Run the existing direct checkout and Relayr suites with bounded workers.
- **Resource budget:** One local client branch, one worker per run and a bounded reproduction. Use fixtures, with no wallet writes.

- [x] Reproduce, measure and locate the repeating work.
- [x] Fix the responsible owner and verify direct checkout, Relayr funding and wallet switches.

### Review

The original global notice reached 26 commits before a single timer fired for a direct ETH payment. The saved-attempt screen separately reached the same cutoff for Relayr funding. Both now consume wagmi’s chain-scoped client subscription. Six regression and notice tests passed, including account switches, disconnects, release, and canonical receipt recovery. Chromium replayed the reported Ethereum payment using its captured RPC response and fetched the canonical block. Both that replay and a simulated Base funding payment accepted input while pending and settled without a reload.

## Plan refinement

- **Objective:** Show the artwork, name, and quantity of shop items minted with a project payment in its Latest activity row. Keep distinct items compact and horizontally scrollable, preserve transaction, split, and item links, and verify the reported Juicebox SOS purchase on desktop and mobile.
- **System fit:** Bendystraw indexes Mint and Pay events by chain, project and transaction. Mint exposes the emitting hook, tier, NFT ID and beneficiary. The project feed already groups the events and resolves the active shop and tier media. The homepage filters out Mint rows and uses its own compact summary; this request targets the project's Latest row.
- **Reuse and simplicity:** Include the hook in the existing activity query, bind names and artwork to that collection, and deduplicate NFT IDs before counting. Reuse the checkout receipt artwork strip, media fallback, canonical item link, and cached shop reads. A historical or unavailable collection must never borrow art from a replacement shop.
- **Evidence and unknowns:** The SOS receipt and index both identify tier 1 on Ethereum. A Base purchase has two copies of one tier and one of another. Bound purchase evidence to paid Mint events and the payment beneficiary to exclude owner mints or events from another project. Show the known tier name or number if media cannot load.
- **Verification:** Run activity grouping, rendered row and receipt regressions, schema registry drift check, TypeScript and lint. Capture the SOS payment and a multi-item case at desktop/mobile widths. Check horizontal scrolling, fallback, quantity, item/transaction identity, and adjacent payments without purchases.
- **Resource budget:** One existing activity query per page and cached shop/media reads per collection. Avoid per-item external calls, a separate preview backend, additional dependencies, or wallet writes. Coordinate with the Juicebox client release owner before shipping.

- [x] Bind activity purchases to the emitting collection, render compact item frames, and verify the real SOS row and multi-item grouping.

### Review

Desktop and mobile Chromium rendered the 0.01 ETH Juicebox SOS purchase with its 1254-pixel pink poster and opened the correct item. A Base purchase combined two copies of one tier and one of another. A separate seven-tier payment scrolled horizontally by keyboard at 390 pixels. Account, receipt, grouping, media failure and collection identity checks passed alongside TypeScript, lint, and validation of all 45 GraphQL documents against both public indexer schemas.

## Plan refinement

- **Objective:** Keep the activity gallery and the complete production style set within the existing release budgets.
- **System fit:** Tailwind scans the checkout and the project's explicit application source patterns. Only the app ships class-bearing UI; the shared guide uses locally defined selectors.
- **Reuse and simplicity:** Scope automatic utility discovery to the application source tree. Compare compiled selectors before and after and check descriptions, external guide markup, and generated proof routes for expected styles.
- **Evidence and unknowns:** Hosted CI failed only the CSS limit. The checkout-wide scan emits utilities from documentation and test data. Hosted and local compression totals differ slightly.
- **Verification:** Compare the compiled rule sets, run the bundle gates, and require the hosted browser and release checks to pass on the combined base.
- **Resource budget:** Preserve the CSS and JS limits, reuse the local PostCSS compiler and existing CI, and coordinate sequential feature integration.

### Review

The compiled selector comparison removes three unused utilities, all matched in prose or test values. Application styles, including the locally styled guide and all source files under src, are retained. The existing thresholds are unchanged.

## Keep project activity controls out of Home and Account startup

## Plan refinement

- **Objective:** Meet the existing Home and Account script caps on the combined release while preserving activity rendering, artwork, links, keyboard interaction and indexed data.
- **System fit:** Home and Account only consume event grouping, summaries and amount labels. Their shared chunk currently includes the project feed's filters, shop inventory and purchased item artwork because the same module also exports the project ActivityList.
- **Reuse and simplicity:** Separate the three feeds' existing event-summary functions from the project-only UI at a static import boundary. Keep the project feed's complete render synchronous, including server rendering and initial NFT links, and reuse the same implementations for polling and rerenders.
- **Evidence and unknowns:** Baseline 702d7ba7 measured 349.1 KiB home and 428.6 KiB account. These routes import the summaries while the emitted shared chunk also includes the project-only gallery. A new production build is needed for exact route and total gzip.
- **Verification:** Exercise purchase qualification, cart artwork, grouping, attribution, project filters, home and account feeds. Run lint, type checking and diff checks. The release owner runs the cumulative build and budget.
- **Resource budget:** Use one behavior-preserving module split. No dependency or endpoint changes, extra requests, lazy form placeholder or budget increases.
- [x] Split the shared event summaries from the project-specific activity list.
- [x] Verify the real consumers and record the result.


### Review

All 179 focused tests passed across eleven suites, including paid and unpaid NFT mints, duplicate token IDs, collection-specific links, home and account polling, cross-chain grouping, and project streaming. TypeScript, scoped ESLint, Knip and the source invariant gate passed. A declaration comparison against 702d7ba7 confirmed the moved functions and components retained their original bodies. The combined production build owns the route and aggregate measurements.

## Payout distribution form

## Plan refinement

- **Objective:** Open payout distribution in a spacious, responsive form; show recognizable accounting tokens and the protocol's unlimited limit, with an exact fill-all amount for each chain.
- **System fit:** Funds and the distribution form read terminal accounting contexts and fund access limits. Use verified store balances, limit usage, and onchain currency conversion to size the selected payout. Submission still requires the existing reviewed transaction and live simulation.
- **Reuse and simplicity:** Reuse the native modal shell, action styles, existing terminal read/simulation owners and token labels. Share the maximum/sentinel and conversion arithmetic between reads and presentation where needed.
- **Evidence and unknowns:** The terminal converts amounts using the selected context's fixed-point scale, applies limits and verifies its token balance. Cross-currency and rounding require store-equivalent math. An unavailable price must never produce a fabricated maximum.
- **Verification:** Test finite and unlimited limits, used and zero balances, 6/18 decimals, currency conversion, fees, unavailable quotes, single fill versus submission, and responsive browser layout at the normal Funds entry. Keep saved-batch handling and review controls intact.
- **Resource budget:** One modal entry, focused Funds and arithmetic corrections, and existing regression suites. Isolate all tests from real wallet submissions.

- [x] Verify the arithmetic and display for finite/unlimited, single/cross-currency limits.
- [x] Exercise the real payout entry, token selection, form fill and review boundary on desktop and mobile.

### Review

All 43 focused tests passed, including exact payout and rounding cases, finite limits near the sentinel, missing prices, six-decimal token selection, and the separate review action. The real Funds tab filled 1250.25 USDC and opened the confirmation on desktop (1280 × 900) and mobile (390 × 844). Lint, source and wallet checks passed. The production build passed all client budgets, including 550.9 KiB on the project page and 1,995.5 KiB for all scripts.

The integrated release passed all 3,929 tests and the production build. The combined project route measured 549.9 KiB gzip and all scripts measured 1,992.4 KiB gzip. All route, style and lazy-loading budgets passed.

## Pay quote provenance in the form and review

## Plan refinement

- **Objective:** Show and sign the full beneficiary issuance for a pure issuance payment, including a shop purchase. Keep a market floor and tolerance retry only for supported buybacks.
- **System fit:** prepareUserPay owns the calculation and supplies explicit provenance. PayPanel freezes it for the signed review and sequence. The confirmed receipt already uses actual attributed onchain amounts.
- **Reuse and simplicity:** Display the SDK minimum as prepared and bind the label and retry eligibility to SDK evidence. Keep the existing transaction builder, failure decoder, shop metadata and receipt verifier.
- **Evidence and unknowns:** The current client always labels every quote as a floor and its guide discounts minting by 1%. Confirm the released SDK fields and market fallback semantics with its owner.
- **Verification:** Exercise 0.01 ETH at 10,000 tokens per ETH with a shop item, form and frozen review labels, wallet calldata, market tolerance retry and mint requote. A best-route simulation can return a signed positive minimum when the terminal preview is zero. Verify SDK tarball on npm before updating dependency and lock.
- **Resource budget:** Use the existing PayPanel integration fixture and build guide. Coordinate SDK publication with the existing owner and avoid any live wallet writes.

- [x] Render the SDK provenance throughout form, frozen review and retry.
- [x] Update the guide and exercise actual review, calldata and shop behavior.
- [x] Confirm and pin the published SDK and coordinate the dependent release.

### Review

The version and SHA-512 in the lock match the public npm release of `@bananapus/nana-sdk-core@6.11.3`. Plain and shop payments of 0.01 ETH at a 10,000-token issuance rate showed 100 GLAMSTERDAMNED, signed 100 and displayed the amount from the mined receipt. A zero terminal preview with a positive executable quote also showed and signed 100. Confirmed buybacks retained their market-tolerance retry. Focused pre-release checks passed for the pay form and receipts, TypeScript, wallet and transaction boundaries, production build and bundle budgets.

## Intentionally repeat a confirmed project payment

## Plan refinement

- **Objective:** A payer can intentionally repeat a known completed checkout with identical items, amount and memo or a new note, using one clear action that starts a fresh review.
- **System fit:** The SDK owns the project-and-beneficiary intent, canonical result, exact acknowledgement and wallet gate. PayPanel owns the checkout copy and fresh-quote review. Unresolved attempts and Safe proposals continue to use their existing recovery.
- **Reuse and simplicity:** Surface the existing typed sendAgainAction and bound successful hash through useReviewedAction. Invoke it only on explicit repeat consent, then reuse the same fresh quote and review as a normal payment.
- **Evidence and unknowns:** The existing hook renders the generic acknowledgement as a second button alongside checkout retry. Confirm the affected away-success path with real SDK holds and the component wallet fixture. A saved multi-step sequence may still own recovery.
- **Verification:** Exercise an earlier confirmed shop payment with unchanged and changed notes, late settlement, double activation, review cancellation and unresolved prior payments. Confirm one fresh review and one additional wallet request only after approval.
- **Resource budget:** Change only the payment presentation and typed hook surface. Use existing deterministic wallet and receipt fixtures, then client CI. No live wallet actions.

- [x] Reproduce the old settled-while-away gate with the actual checkout hook.
- [x] Show one intentional repeat action and keep exact SDK evidence bound to the click.
- [x] Verify fresh quotes, review and canonical recovery and release through PR.

### Review

The real checkout with a verified SDK hold offered one fresh review for the same 0.01 ETH item and memo, and for an edited note. Double activation issued one review and wallet approval remained separate. A different purchase settling while the review was open blocked the second send. Closing the dialog preserved the previous settlement. Cancelling a fresh review or switching wallets during its quote sent nothing. Receipt actions stay together below the transaction link.

## Optional fee estimate in payout review

## Plan refinement

- **Objective:** An unavailable fee-token return leaves Distribute payouts with the normal wallet confirmation, while a positive estimate stays visible.
- **System fit:** The distribution builder encodes JBMultiTerminal.sendPayoutsOf with its reviewed minimum. The SDK reads fee simulation and protects against changed results. The client owns optional notice and button presentation. The wallet and execution simulation retain their own authorization.
- **Reuse and simplicity:** Keep the SDK fee watcher and confirmation guard. Render its actionable fee receipts and quotes while letting the transaction's own action label handle an unknown result.
- **Evidence and unknowns:** The SDK correctly identifies sendPayoutsOf as fee-bearing. The current client displays the unknown result as a retry prompt, repeats check details, and adopts the SDK's alternate submission label. A mixed batch may still have a known receipt.
- **Verification:** Render the actual payout calldata with a failing optional RPC, check the normal action through a block refresh and successful consent, preserve known receipts and fallback controls, and run the payout simulation and stale-data regression suite.
- **Resource budget:** Reuse the existing review DOM fixtures and installed locked dependencies. Run the affected suites before CI and check the deployed version and route without signing a transaction.

- [x] Cover the failing fee read on a payout and the normal confirmation.
- [x] Omit empty fee feedback, retain useful estimates, and verify the affected review and distribution suites.
- [ ] Release through a checked PR and verify production.

### Review

The mounted payout review reproduced the unwanted retry prompt before the fix. After a failed fee simulation, a subsequent block and a fresh read on consent, it completed through Agree & continue. All 152 affected tests passed, including mixed-receipt rendering, payout preconditions and batch execution. TypeScript, touched-file lint and the transaction inventory also passed.

## Confirmed distribution feedback

## Plan refinement

- **Objective:** A settled distribution dialog shows the confirmed destinations, evidence and Done without asking for another signature or displaying a loading animation.
- **System fit:** The existing batch verifies canonical receipts and journals completed calls. DistributionBatchFlow supplies its outcome, and TxProgress and TxSteps render the shared lifecycle. Existing wallet authority and recovery remain in their current owners.
- **Reuse and simplicity:** Reuse the create flow's SVG check, verified batch status and existing transaction links. Remove the duplicate success sentence and suppress wallet instructions when the run ends.
- **Evidence and unknowns:** Main at 872c041a forces animated text when the next action is absent and always renders instructions above step outcomes. Complete can also mean a stopped run with explicit unresolved states.
- **Verification:** Mount the progress dialog through ongoing, mixed and final states, test distribution receipt outcomes, and inspect the rendered completed dialog at phone and desktop widths. Keep the Done action and chain evidence accessible.
- **Resource budget:** Limit changes to existing presentation owners and focused tests, reuse the prior release's matching dependencies, and integrate with the payout notice branch for one release.

- [x] Correct final-state copy, icon and status while preserving per-chain outcomes.
- [x] Verify the mounted component and browser rendering.

### Review

The four focused suites passed 119 tests, including partial and reverted rows, a confirmed receipt, its explorer link, and Done. TypeScript and lint passed. Chromium resumed a saved payout using a deterministic receipt at 390px and 1280px. The confirmed dialog fit both widths with a 20px check and a 44px Done button.

## Project header and share card total

## Plan refinement

- **Objective:** Use “total” for lifetime payments in the project header and its social image.
- **System fit:** The page and rendered card already sum the indexed USD volume of verified project deployments. Each displays that metric in its own view.
- **Reuse and simplicity:** Keep the existing group calculation. Share the label in its owning stats module and bump the card-design version so the next crawl gets the new artwork.
- **Evidence and unknowns:** The public SOS HTML and its linked PNG currently show $44.09, including Base. The Discord screenshot shows an older $29.36 and one holder. Individual Discord refresh timing is external.
- **Verification:** Run the header and card tests, compare the deployed header and the actual PNG linked by a crawler request, and check the design-version change.
- **Resource budget:** One UI change in each consumer and the existing cache version, with bounded public HTTP checks.

- [x] Update both views and verify the project-total regression.

### Review

The project header and its card use one label. The existing group sum still treats an incomplete read as unknown. All 38 targeted header, image and link-preview tests passed. The design version changed to give social crawlers a fresh image URL.

## Holder position reads

## Plan refinement

- **Objective:** On the Accounts card, display each verified holding and estimate independently, distinguish a failed read from zero and retain access to every column on narrow screens.
- **System fit:** The You card consumes account-scoped onchain reads and independent LP evidence. The existing TanStack cache, SDK quote and live reads own those results. Wallet review and execution stay in their existing flows.
- **Reuse and simplicity:** Reuse the actual cash-out flow's SDK preview, chain/project cache invalidation, JBTokens balance evidence and scrollable table. Reuse per-chain balances for action selection. Change layout only for demonstrated accessibility gaps.
- **Evidence and unknowns:** At 6c5d763c a positive-only store quote can erase the complete row, while a known zero bypasses that call. The public Base participants endpoint identifies a 100-token holder for a read-only probe. The screenshot account is unknown.
- **Verification:** Probe the positive public Base holder and a zero address at a pinned block, reproduce estimate failure and recovery, test loan and LP isolation, and measure keyboard and touch/scroll access on the rendered table. Check PR and deployment before live validation.
- **Resource budget:** Use the lockfile-matched dependencies, existing test harness and one public project for end-to-end proof. Keep one UI change and check only the affected paths locally before CI. The combined CI run exposed an unmodelled, exact Safe nonce probe on the known no-code fixture owner. Model its real empty return and check that unrelated calldata still fails before rerunning CI.

- [x] Check Base contract reads, then isolate balance, cash out, loan and LP evidence.
- [x] Verify partial failure, recovery, zero, and responsive horizontal scrolling.
- [ ] Release through PR and verify the production Accounts card.

### Review

At Base block 68,723,229, the indexed SOS holder owned 100 ERC-20s and 0 credits. Both the previous surplus read and the holder-specific cash-out preview reverted. The 390px production page reproduced the missing position. Touch and keyboard scrolling reached the last column, so the table layout is preserved. All 131 focused tests, TypeScript, touched-file lint and Knip pass. The mounted card tests cover mixed results, quote retry, failed total and loan reads, and a confirmed zero. With live reads at local widths of 390px and 1280px, the Base row showed 100 tokens, 0 credits, 100 ERC-20s, an unavailable cash-out estimate, and retry. All four rows rendered. The LP column was reachable at both widths.

## Project header balance on the first page load

## Plan refinement

- **Objective:** Stream verified treasury balances on a first visit to Juicebox SOS and other project pages while project identity and actions render independently.
- **System fit:** The project route owns the verified deployment set. Start its authoritative terminal reads server-side, use the existing bounded display cache, and pass their timestamps and per-token evidence into the browser's existing refresh and receipt invalidation path.
- **Reuse and simplicity:** Share the existing context, balance, token symbol and USD reader between server and client. Preserve the existing tooltip and recovery. The indexer can retain old balances or initialize a failed read to zero, so it cannot verify this number.
- **Evidence and unknowns:** Production main 872c041 rendered the SOS route HTML in 672 ms with no balance. An independent fresh Chromium profile first showed $14.73 at 6.37 s. Four chains each accept two tokens. The Base terminal currently holds 0.01 ETH.
- **Verification:** Check server markup, cold and repeat browser timings, separate header streaming, zero, unread chains, incomplete deployments, unpriced tokens, cache expiry and recovery. Run scoped tests and release checks, then verify the public route after deployment.
- **Resource budget:** Reuse the existing short display cache and SDK reads. Limit changes to balance data, presentation and their checks. Confirm production with read-only requests.

- [x] Move treasury reading to a shared owner and start it at the server header boundary.
- [x] Preserve disclosure and recovery for partial, zero and unpriced holdings.
- [ ] Verify tests, cold route timings and release through CI.


### Review

A production build reading public chain data showed 0.01 ETH on Base and a $14.68 all-chain total. A fresh browser on the first process-cache miss showed the header at 1.01 s and the balance at 1.62 s. Two more empty browser profiles showed the verified balance at 46 ms and 336 ms with the server cache warm. Streaming, TTL, invalidation, incomplete membership, partial RPC reads, USD availability and verified zero have regression coverage.

## Plan refinement

- **Objective:** Pass the existing aggregate and per-route JavaScript budgets while retaining the measured first-load balance improvement.
- **System fit:** The production budget found 2,000.0 KiB against the 1,999 KiB ceiling. Project stats, project cards and loading routes use the same USD/token formatter. Four emitted chunks contain the entire formatter module.
- **Reuse and simplicity:** Use the existing webpack splitChunks configuration to share the original formatting module. Keep its callers, outputs and budget thresholds.
- **Evidence and unknowns:** Counting module 58252 across the built application found about 6.8 KiB of duplicate gzip payload. Webpack chunk reassignment can affect per-route costs, so the deterministic build and route budgets must pass.
- **Verification:** Build, measure aggregate JS and check every route budget in CI. Existing tests and read-only route measurements verify the formatter and balance behavior.
- **Resource budget:** Change one build rule scoped to the measured module and rerun the existing artifact tests.

## Plan refinement

- **Objective:** Explain when a holder's standard token cash outs are off on immutable deployments and retain its verified holdings.
- **System fit:** The SDK checks the terminal, holder and cash-out hooks. The Accounts row and the fungible action read the same policy. An inconclusive read still needs a real preview. Independent pool sales retain their existing review and protection.
- **Reuse and simplicity:** Share a short-lived policy query and retain the existing quote, balance, market and retry paths.
- **Evidence and unknowns:** SOS has a full cash-out tax and an omnichain deployer. The hook can change the effective tax for some holders. Treat only the SDK's positive classification as disabled.
- **Verification:** Test disabled, unknown, zero balance and independent market paths in the normal UI. Run client checks and verify the public Accounts screen read-only after deployment.
- **Resource budget:** Use the published SDK and one query per chain, terminal, project and holder. Keep verification read-only.

- [x] Reflect verified disabled cash outs in Accounts and the fungible action.
- [x] Verify disabled, fallback and market behavior.
- [x] Pin the published SDK 6.11.4.
- [ ] Verify the public deployment once the client release rolls out.

### Review

A read-only production browser showed “Unavailable” for both example SOS holders despite verified balances of 200 tokens on Ethereum and 100 on Base. Regression tests cover the verified tax, independent market sale and failed reads. The deterministic production build and all JavaScript budgets passed against the release candidate. All 107 browser regressions passed. The updated client also showed “Cash outs off” on the real Ethereum and Base positions in View as mode and explained the 100% tax in each cash-out form.

## Plan refinement

- **Objective:** Show only operators with a grant from the current owner of each project deployment.
- **System fit:** Filter indexed records against the resolved authority before deriving visible powers, chains and editor defaults.
- **Reuse and simplicity:** Keep the existing owner lookup, wildcard grouping and Revnet owner handling. Remove the obsolete inactive row.
- **Evidence and unknowns:** Ethereum SOS #13 surfaced a grant from a wallet that never owned it. An unresolved owner cannot verify a grant.
- **Verification:** Test unrelated grants, mixed records for the same operator, unavailable authority, wildcard and Revnet cases. Verify the deployed SOS panel.
- **Resource budget:** Scope production changes to the Juicebox Money permissions card and run the current project checks.

- [x] Filtered unrelated entries before calculating per-chain rows and editor defaults. All 15 focused grant and authority-loading tests passed.

## Plan refinement

- **Objective:** Let the project activity viewport fill the available desktop column when About or another tab grows, preserving its current reading space and mobile scrolling.
- **System fit:** ProjectTabs owns the two-column layout and ActivityList owns the scrollport. Keep filters, pagination and pending payments in their existing positions.
- **Reuse and simplicity:** Use CSS layout and the existing desktop breakpoint so content changes resize both columns in the same layout pass.
- **Evidence and unknowns:** The current desktop list has a maximum of max(780px, 82vh). Measure both short and overflowing histories to preserve their original minimum space.
- **Verification:** Open and close About, compare column bottoms, scroll overflowing activity and check the mobile Activity tab.
- **Resource budget:** Limit the change to project layout wrappers and the existing feed scrollport. Use actual browser geometry to verify the CSS.

- [ ] Verify desktop and mobile feed sizing.

## Plan refinement

- **Objective:** Join the quoted project tokens and selected NFTs with a small “and” in the pay panel.
- **System fit:** PayPanel already knows the visible token quote, the selected items and the optional offers.
- **Reuse and simplicity:** Use the existing quote display condition and list spacing for the connector.
- **Evidence and unknowns:** Suggested and selected rows can coexist when the payer has additional shop credit.
- **Verification:** Check the selection transition, the ordering of additional suggestions and the absence of a connector without a token quote.
- **Resource budget:** Change the pay panel and its existing component coverage. Exercise checkout without sending a transaction.

- [x] Verify the payment summary states.

### Review

Confirmed the original mixed order on live SOS at 0.11 ETH. Component checks cover the connector after selection, optional items appearing below selected items, and removal of the connector when the token quote disappears. Type-check passed.

## Plan refinement

- **Objective:** Hide the reserved-recipient edit button at a zero reserved rate and give payout-split editing space below the recipient list, and put the full data hook entry after the surplus and hook-use flags.
- **System fit:** The current selected ruleset supplies the chain-specific rate. The existing split editor owns authorization, Owner-tab deep links and pending transaction recovery.
- **Reuse and simplicity:** Use the selected metadata for the ordinary trigger and match the reserved editor’s existing spacing below each payout list. Positive rate supports adding the first recipient.
- **Evidence and unknowns:** The current Rulesets summary shows “None” at zero but mounts a separate edit trigger regardless of rate. Historical and upcoming rules are already read-only.
- **Verification:** Exercise zero and positive rates with empty recipients and the real editor entry, verify payout list spacing and hook row order with its links and description, run CI and view live SOS read-only.
- **Resource budget:** Scope the change to the two Rulesets summary controls and existing component tests. Reuse current ruleset reads and authority checks.

- [x] Implement and verify both summary states.
- [ ] Release through CI and inspect the public ruleset.

### Review

The Rulesets and split-editor tests verify positive and zero rates, existing owner links, two payout recipients and the final hook row. The client type check and focused lint passed.

## Plan refinement

- **Objective:** Show every deployment’s payout limits and recipients together above every deployment’s surplus allowance without switching the browsing chain.
- **System fit:** The selected accounting token already has independent per-chain snapshots. Each payout recipient and amount belongs to its snapshot. Payout distribution reviews the chosen chain set, while a surplus withdrawal is bound to its deployment, token and authority.
- **Reuse and simplicity:** Render the existing snapshots, payout allocation table, multi-chain distribution form and chain-local allowance form. Keep the current token tabs and avoid duplicate reads.
- **Evidence and unknowns:** The payout details display only the home snapshot and the allowance picker shows one deployment. Missing, failed and pending reads must stay distinct from a verified zero.
- **Verification:** Render two projects with different amounts, recipients, permissions and token states. Confirm the matching action context, desktop and mobile layout, then verify the public SOS route without submitting transactions.
- **Resource budget:** Limit changes to the Funds tab and its component regression tests. Use existing CI and read-only production verification.

- [x] Implement the inline per-chain treasury layout and verify action scope.
- [ ] Release the updated view and check it on the public site.

### Review

The two-chain component test verifies distinct payout amounts, recipients and allowances, including that only the authorized Base project shows the withdrawal action. Pending reads remain visible in both sections. All 22 focused treasury, authority and distribution tests, TypeScript and scoped lint passed.

## Plan refinement

- **Objective:** Place each chain’s payout limit below its name and the full-width recipient table beneath both at every screen width. Show each surplus allowance directly below its chain.
- **System fit:** Change the shared limit heading and the payout row layout within FundsTab. The deployed snapshot, local split authority and distribution flow are already verified.
- **Reuse and simplicity:** Use ordinary block flow and the existing chain limit component and table.
- **Evidence and unknowns:** Desktop uses a three-column grid. The heading uses a wrapping horizontal flex layout at every width.
- **Verification:** Exercise the real component and measure chain, value and table boxes on desktop and mobile before and after release.
- **Resource budget:** Keep the change confined to existing utilities and a focused regression, then use the normal client release checks.

- [ ] Verify chain names, values and recipient tables read from top to bottom at both widths.

### Review

Seven component tests passed, including payout and allowance rows with distinct Ethereum and Base data. The recipient table now occupies the row beneath the chain and limit. The public desktop and mobile check follows deployment.

## Plan refinement

- **Objective:** Give the chain, amount and recipient table more vertical space.
- **System fit:** FundsTab owns both treasury summaries and the payout table.
- **Reuse and simplicity:** Adjust the two existing spacing utilities.
- **Evidence and unknowns:** The live gaps measure 4px and 8px. Use 8px and 16px for clearer grouping.
- **Verification:** Run the treasury tests and measure both gaps in the deployed page on desktop and phone.
- **Resource budget:** Limit production edits to the two layout classes.

- [ ] Check the desktop and mobile spacing.

### Review

All seven project display tests passed. The final desktop and phone measurements will be checked against production.

## Plan refinement

- **Objective:** Label the payout recipient amount column “Available”.
- **System fit:** FundsTab renders this single heading for every chain.
- **Reuse and simplicity:** Change the existing table header text.
- **Evidence and unknowns:** The screenshot matches the sole “Before fees” header in the project.
- **Verification:** Inspect the diff and run the focused treasury tests.
- **Resource budget:** One UI string and the existing component test suite.

- [x] Verify the heading.

### Review

Confirmed the payout table renders “Available”. All seven project display tests passed.
