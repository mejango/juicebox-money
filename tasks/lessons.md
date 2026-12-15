
## next build vs running dev server (2026-07-16)
`npm run build` and `next dev` share `.next/` — running a production build
while the dev server is up clobbers its chunk cache (pages 404 their JS/CSS,
render unstyled). If a build is needed while dev runs, restart the dev
server afterward (kill next-server + `npx next dev -p 3006`), or build in a
checkout/worktree copy.

## 2026-09-03 — "fix X too" means every surface X has, not the easy one
jango asked for the later-ruleset start control on juicescan "too" and I ported only the launch flow,
noting the queue editor as a "scope limit" because its anchor looked unknown. He pushed back: both
sites should have the full queue-ruleset experience. The anchor WAS knowable (the parent ruleset is
read on-chain). Rule: a parity request covers create AND queue editors on both webclients; when a
piece looks blocked, check whether the missing input is actually available before scoping it out,
and if it truly is blocked, say so up front and ask rather than shipping around it.

## 2026-10-06 — Pending routing belongs to the receiving project
Show payments awaiting routing on the destination project, not the source that initiated them. Scope queries, validation and new activity to destination projectId; preserve sourceProjectId in committed on-chain call data. Test unequal source/destination IDs.

## 2026-10-06 — Destination changes include saved recovery discovery
When moving an action between project pages, migrate discovery of durable recovery state too. Authenticate the destination from immutable call data, hide source-only saved batches, and retain original scope/action/transaction hashes for resume. Give fresh destination actions a separate namespace so legacy source aliases cannot capture them. Completed calls must not keep an unrelated page's recovery card visible.

## 2026-10-06 — Saved progress is not the pending inventory
Show indexed pending payments while RPC checks run; state loading/errors explicitly. Label saved batch counts as saved selections and never imply they represent every pending payment.

## 2026-10-06 — Untouched drafts should not constrain a refreshed selection
Separate local intent from potentially exposed execution using the journal owner’s conservative classifier. Zero handled calls does not prove no submission. Replace proven untouched drafts only after locking and rechecking every original and replacement alias.

## 2026-10-06 — Recovery restrictions need observable reasons
Explain the persisted state that requires resume, rather than repeating zero completed attempts. Offer a read-only recheck through the owning release proof when safely available; never infer that the actual user batch is unfunded.

## 2026-10-06 — Pace egress, not response completion
A two-worker chain-check limit makes unrelated chains wait for slow responses. Pace actual browser RPC request starts in the shared transport, let independent checks overlap, and still drain every check before quote/payment decisions.

## 2026-10-06 — Exercise persisted recovery through the actual caller
Mocked journal storage cannot verify serialization or reload identity. Cover quote creation, modal reopening, funding and recovery with the real writer/reader. Safe-scoped status checks use the saved funding identity; connecting a different wallet must not prevent read-only reconciliation or authorize that wallet to fund. Reproduce the reported click sequence before attributing an automatic error to a payment click.

## 2026-10-06 — An unused Safe quote must not block the current transaction set
A lost quote response is not a submitted wallet payment. Use the shared Safe lifecycle's funding-evidence decision to let users review and quote the currently ready set again, including changed chain selections. Preserve real or ambiguous funding and verify the complete user journey through an explicit payment, rather than stopping at recovery diagnostics.

## 2026-10-07 — Independent account and queue reads should progress independently
Do not hide every chain behind the slowest account classification or mount a queue only after its parent repeats the same expensive Safe checks. Share display queries, show each verified result as it arrives, and leave live authority and execution checks at the transaction boundary. An RPC failure means unknown with retry, never a guessed EOA or contract type.

## 2026-10-07 — Progress labels must follow the operation and its evidence
Use shared lifecycle phases to distinguish quote requests, wallet confirmation, payment confirmation and destination execution. Render each canonically verified chain immediately while other chains remain pending, and keep its transaction link visible. Verify delayed responses and receipt arrival through the actual controller and storage; a funding receipt must never stand in for a Safe execution receipt.

## 2026-10-07 — Automatic work is status, not an idle action
During automatic Safe checks and quote preparation, show one passive progress indicator and retain dismissal. Do not render a disabled action or empty payment selector before a quote exists. Keep phase copy in one location and verify that real controls appear only when usable data is available.

## 2026-10-09 — Submitted payment confirmation is recoverable
- User reported that a batch showing confirmation uncertainty succeeded and registered on continuation, then requested the equivalent Juicebox Money check.
- Keep typed submitted-payment errors bound to their exact durably saved hash/chain; continue canonical reconciliation without another payment. Hashless, mismatched and unavailable proof remain pending. Foreground recovery must use the exact submitted scope/ID, including after replacing a draft.
- Gates: raw lifecycle regressions enforce one wallet payment and canonical funding/destination proof; PendingPayments tests enforce exact recovery identity, while modal error checks preserve readable full hashes.

## 2026-10-11 — Native market copy uses ordinary punctuation
The user rejected middot separators in the new native market views. Use ordinary punctuation in summaries, captions and retry copy. The actual native Entries browser view now asserts that no middot is displayed; preserve snapshot/receipt evidence instead of removing audit details with decorative copy.

## 2026-10-11 — Protocol identity is not application identity
The user corrected a Metalog-specific native inventory classification: SDK Defifa detection proves only the protocol family. Defifa inventory must display actual tier names, independent prices, current supply and phase without numerical-range assumptions or automatic application links/advice. Curve information belongs only in Metalog; generic Defifa consumers must not expose application-specific curve views or infer a Metalog collection. Existing browser and payment tests enforce nonnumeric names, mixed prices and absent automatic Metalog navigation.

## 2026-10-11 — Honor the final consumer boundary
The user explicitly removed curve information from Juicebox Money and Juicescan. Keep generic Defifa tiers and protocol Flavor; remove curve tabs, Metalog API callers and curve-only dependencies/fixtures from these consumers. Native desktop/mobile tests assert no curve controls, automatic Metalog links or API requests while preserving SDK inventory and writer guards.

## 2026-10-12 — Scope compatibility to the operation
The user requested basic Juicebox actions for Defifa without inert UI. A generic pay metadata incompatibility must not disable hook-free add-to-balance or compatible fund/admin actions. Keep native pay preparation explicit, but scope mint identity/start/pause guards to minting. Actual payment-engine tests prove native/unknown funding while ordinary pay and reviewed-account protections remain enforced.

## Defifa native action verification
- Development SDK installs must preserve the existing lock graph. Do not use --package-lock=false for no-save previews: ranged dev dependencies may drift and invalidate baseline comparisons. Restore npm ci, install a checked package against the lock, and rerun final gates.
- Reuse actual app control classes (input-well and padded buttons), then inspect mobile browser artifacts; nonexistent class names can leave working controls visually unrecognizable.
- Native attempt guards must survive mode/tab/remount and reload through the shared recovery owner. Local refs alone do not preserve unknown direct submissions.

## 2026-10-12 — Shared auxiliary reads must honor the RPC owner
Live native acceptance found owner/account ENS names still used publicnode through an older production-only client branch, although primary protocol reads used Center. Route the single ENS client through the existing Center transport for name, address and handle consumers alike. A regression invokes real forward/reverse ENS reads and asserts every RPC URL/origin uses Center; deterministic alias behavior remains covered.

## 2026-10-12 — Image availability requires actual decode evidence
- Live preview acceptance found valid JSON and a returned SVG URI did not imply the SVG would decode: middle-tier images had naturalWidth zero. Verify each visible image's actual browser decode or a graceful named fallback, including selected thumbnails. Keep malformed untrusted metadata unchanged and place cosmetic failure handling in the shared presentation owner.

## 2026-10-23 — Validate the configuration that will be encoded
A Simple launch must activate preset rule settings, including issuance denomination, while saving Custom rules separately for restoration. Preserve that separation through reload and export/import. Scope stage-specific checks to the active flavor; continue validating shop settings that every flavor encodes. Derive visible launch requirements from the same checks that disable the button. Reproduce disabled actions with the exported draft rather than inferring hidden values from review labels. Rendered launch regressions enforce this boundary.

## 2026-10-24 — Make summary layout consistent and distinguish launch prerequisites
Keep labels on one line in modal summaries, align values in one column including rule lists, and show one creation-fee total with an accessible per-chain disclosure. A combined wallet/forwarder error cannot identify the failed condition: read each prerequisite and distinguish exact EIP-7702 delegation from arbitrary contract code before deciding supported execution paths. Preserve signature, canonical transaction and recovery proofs.

## 2026-10-24 — Validate effective chain values and encoding syntax
Recipient, approval and payout overrides constrain only chains the current action encodes. Preserve inactive drafts, but validate each selected chain's override-or-default value instead of every saved override or an unused fallback. Money fields passed to parseUnits reject exponent/hex syntax at admission; percentage splits use Number and must retain tiny scientific-notation shares loaded from existing splits. Focused rendered launch and draft regressions enforce these boundaries.

## 2026-10-24 — Follow alignment corrections without combining fields
When the user asks modal values to match the base page's left alignment, preserve separate Launching, Chains, Accounting and Rules labels. Do not infer that adjacent labels form a combined phrase. Keep label nowrap behavior while aligning all values at the existing column start.

## 2026-10-24 — Wallet acquisition remains preparation
A current-client getter can still resolve a connector captured before an awaited provider or chain read. Acquire the explicit current connector, retry UID drift, and invoke the actual wallet method synchronously after final account, chain and route checks. Test the installed wagmi implementation with acquisition held open, not only a ready-client mock. Mark only proven pre-invocation send failures for SDK cleanup; preserve visible refusal lines and never reclassify actual wallet errors or signature refusals as user cancellation.

## 2026-10-24 — Draft policy must protect generic queued authorizations
A correct shop compiler does not constrain a previously queued Safe transaction. Reuse the decoded shop policy for new generic Safe signatures, execution and funding, including supported wrappers. Keep passive signed/funded status and receipt reconciliation outside that guard. Actual-module queue and recovery regressions enforce the boundary.

- 2026-11-07: "Owners" means token holders only on revnet surfaces. Custom projects and shared copy say "holders". Before applying a review's naming pick across a site with two flavors, ask whether it holds for both.

- 2026-11-07: Local renders with no keys rate-limit and fake failures. Check new code against real data by forwarding `/api` and juicebox.center RPC to live juicebox.money through Playwright routes, and compare with the live page before believing a data symptom.

- Explain suggested shop items in terms of the payment, show the artwork beside each name and quantity, and keep the action label short.

- Match suggested items to the cart layout when the payer can choose rows. Give each row its own Add action and verify individual picks preserve the typed payment.
- Give small or transparent shop artwork a visible frame in the cart. Check actual thumbnail size and border at both phone and desktop widths.
- When a checkout item is shown before and after adding it, show its unit price in both rows. Verify discounted and multiple-quantity examples in the shop currency.
- Reproduce add, remove, and retype with retained cart items. Keep new credit, prior credit balance, and an unaccepted offer distinct in checkout. Mark a previous cart quote as provisional while preparing current NFT metadata.

- In item details, show stock in Supply by chain. The quantity control needs local sold-out feedback only. Check both finite and unlimited inventory for duplicate labels.
- Group selected NFTs with the payment receipt using spacing. Keep item thumbnails framed, and omit the outer rules around the selected list in ordinary and native checkout.
- Keep a secondary project header action in the logo row on small screens. Keep the visible outline snug to the label inside the 44 px touch target, align the target with the logo and leave the title its own full-width row.
- For Juicebox project shares, let the project artwork supply the color. Use a quiet neutral field and make lifetime volume and distinct token holders or owners primary facts. Verify exact zero independently of missing or incomplete indexer data.
- On Juicebox homepage and project share cards, the page's existing cream fills the whole canvas. Leave project and fruit artwork on this background, without a circle, panel or backing tile. Measure visible ink for headline-to-tagline spacing. A roughly 35px visible gap in the 1200px homepage artwork keeps the copy together. Use the official full wordmark as one image directly beneath the project artwork or monogram with both right edges aligned. Use the same 64px outer margin on each side of the card. Align the top of the artwork with the title and keep a clear gap before the platform signature. Position metrics directly beneath the tagline using a fixed, comfortable gap.
- Fit a share headline to its two-line space using glyph width and word boundaries. Measure the rendered title with its tagline and footer present, including a visually wide short name and an unbroken name.

- The legacy 404 orange belongs directly on Juicebox Money’s cream. Preserve its pose, falling ice and shadow when removing the oval baked into the archival illustration.

- On confirmed Juicebox payment receipts, use the original carton beside the status. Keep receipt metadata upper left. Center each received item's artwork and caption, preserving its natural ratio and a maximum height of 176 px, in both receipt and share views. Frame each purchased image at its rectangular canvas edge with a 1px neutral gray border directly on the image. Keep padding at zero inside the frame and the caption outside it. A single keyboard-focusable horizontal strip exposes all purchased tiers and quantities without expanding any rows. Align receipt and share actions at the right. Keep the submitting status directly under the orange illustration while confirmation is pending.

- Write payment shares in the payer’s voice. Show the actual outgoing post before sharing. Use “Just paid” with the confirmed payer amount and “got a Work Station” for a single purchase. Attribute gifted items to the gift, and keep the visible post, clipboard and native payload consistent.
- Shop item shares use the explicit Copy link, Post on X and More options controls. Test each one with the collection-scoped item URL.
- In the create wizard, give every completed step a melon-green circle and outgoing line. Use the same validation state for the checkmark so an incomplete step keeps its number.

- In project settings, name the ERC-20 action from the selected chains’ token addresses. Verify credits-only, deployed and mixed selections. Keep a user-entered project ticker intact through creation, draft import, deployment and metadata updates up to the 32 characters supported by the shared .jb file format.
- In a multichain launch, show a saved signature as a completed authorization step. Only a verified destination receipt confirms the project. Describe the signature deadline separately from the onchain check that permits cancellation.
- Switch launch progress to payment confirmation as soon as the wallet returns a hash. During bundle polling, show each created project as soon as its bound transaction, receipt and project ID verify. Keep unresolved destinations pending.

A correct href can still feel unresponsive while the browser waits for a dynamic route. Check the hit target and withhold the route response in a browser test, then confirm the UI acknowledges the click and the destination opens.
- Keep the shop preview’s price text on the same baseline when the cart badge appears. Measure the text against the card edge across selection states and viewport sizes.
- ENS Manager and the deployed handle contract can resolve through different registries. Describe the contract’s ENSv1 requirement when the direct resolver is zero, and show unavailable reads separately so users can retry without changing their ENS configuration.

- For shop share previews, verify the actual pixels of the reported item against its detail artwork. PNG provenance metadata can contain SVG text. Classify the raster by its signature and retain decoder verification and limits.
- Label price-based shop voting units “Same as price”. Explicit units are whole counts. For low-price ties, use the original AddTier configuration to distinguish custom units that happen to match the price.

When one payment amount can become shop credit or buy suggested items, present those as alternatives above the Add controls. Check both the earned amount and eligible tiers again after a selection so the same purchasing power is never presented as two benefits.

Base singular shop copy on exactly one available unit. A single row can offer multiple copies of the same tier.
- On the activity feed, use the same padded disclosure for chain and event filters. Show the network logo with its name, and verify the opened menu with loaded images and a keyboard selection at both phone and desktop widths.

Let a payer acknowledge a completed attempt’s transient feedback in the panel. Keep the draft and the SDK transaction record separate from this display choice, and test a second identical cancellation. Use the requested “in shop credits you could put toward these:” introduction for every nonempty list of eligible purchases.

- Token review diffs use each selected, deployed contract’s reported name and symbol. A project-name default or missing token has no old value to display. Cover the actual review rows for deployment, renaming, and mixed chains alongside the raw call arguments.
- An authority submission can contain pending Safe actions alongside confirmed executions. Use returned execution states for headings, and retain chain counts in completion status when changing the copy.

- For multichain wallet progress, carry the typed signing event and original call positions all the way to the visible rows. Verify the fourth signature, quote choice, separate funding chain and destination receipt evidence in the same view.

A reviewed fee ceiling is separate from choosing where to pay a live multichain quote. Show each exact available offer and request confirmation before a fresh wallet payment. Bind any prior fee review to its original funding chain.

- A Safe fee quote needs the payer's explicit selection even when only one network is available or the connected chain matches. Reset the choice on a fresh quote and after a definite rejection. Verify the submitted funding hash, chain, and processing artwork independently of each destination's execution proof, including after reopening the saved bundle.

- Trace every Relayr entry to its real transport and saved journal when aligning progress. Map signed requests to their reviewed chains, show a submitted funding hash independently of destination execution, and distinguish a Safe proposal from a confirmed action. Exercise both a fresh review and a resumed review at their normal controls.

- Back Office form submits should fit their label and sit at the right edge of the editor, with room to wrap beside secondary actions and a 44px tap target on phones. Verify the actual project details and token forms at both widths when changing their footer.

- In a funded multichain run, give the payment one status and a named explorer link. Keep transaction identifiers in link targets or details, and use a verified destination receipt before marking its review row confirmed. A restored funding event must reveal this progress even when the current tab never opened a review.

- For a signed action with several destinations, show completion from each matching canonical receipt. Repeat status polls must still check unresolved hashes while avoiding duplicate journal writes and progress renders. Test fresh and reopened payment journals with the same evidence.

- Show the Juicebox Money yo-yo for each submitted onchain step, including approvals, funding and the outer transaction that executes a Safe proposal. Drive it from receipt evidence and keep its status below the illustration. Test direct, recovered and queued paths separately.

- Payment activity artwork follows the mint log’s collection, chain, project, and tier. Count distinct NFT IDs and keep the actual purchased items with their payment when filtering. A replacement shop or a separate owner mint cannot supply its artwork. Check a real poster, a missing-art item, and an overflowing multi-item rail in the browser.

- Show protocol-unlimited payout limits as “Unlimited” and fill the distribution field with the actual spendable gross amount. Reconcile the selected token, limit currency and decimals, and show both controls legibly on small screens.

- For token-return estimates, display and sign the SDK’s minimum from its explicit quote basis. Pure issuance protects the full beneficiary issuance. Only a priced buyback has an adjustable market tolerance. Shop metadata does not establish either basis. Exercise form, review, wallet arguments and confirmed receipts for both paths.

- When a verified earlier payment blocks a deliberate repeat purchase, name the previous success and give the payer one action to start a fresh checkout review. A change to the memo, amount or cart does not grant permission to repeat a payment. Keep pending and uncertain attempts with their original recovery.

- For optional fee-token estimates, exercise a fee-bearing call with a failing read and a new block. An unavailable estimate should leave the original action and wallet consent in place. Preserve any known receipt in a partially estimated batch.

- Drive the distribution receipt from verified chain outcomes. Give completed rows the app’s SVG check and leave wallet instructions and animation with the outstanding action. Test the final dialog, its transaction evidence and Done at phone and desktop widths.

- Use the same lifetime payment label in the project summary and social image. Check the current versioned PNG alongside the page before attributing an older embed to missing chains.

- A clipped final column in a screenshot can be the starting position of a horizontally scrollable table. Check the last cell with touch and keyboard before redesigning a responsive table.


- Project header balance needs a fresh-browser check on the normal URL. Measure both header and balance paint. Stream short-lived terminal evidence independently of identity and payment controls, and show a zero only when the whole deployment set and its balances are known.

For a failed cash-out preview, check the effective policy for the holder and hook. Show a disabled cash out only with affirmative evidence and keep independent balances and exit routes available.

## Project permission identity
An indexed grant can predate its project. Match the granting account to the verified owner on its chain before combining permissions or seeding an editor. A missing owner leaves that chain unverified.

## Desktop project activity height
Verify the feed with About both collapsed and expanded. A populated feed needs a bounded intrinsic height so a long history scrolls internally while the details column can still provide additional space.

In a mixed payment preview, show quoted tokens and selected NFTs together before offering items the remaining shop credit could buy. Check the order with a partially spent budget.

For ruleset summary actions, use the selected ruleset's rate to decide whether a recipient editor is relevant. A positive rate with no split rows still permits adding the first recipient. Keep deliberate owner entry points and transaction recovery available.

When a treasury view summarizes multiple deployments, show the selected token’s values, recipients, and allowance permissions from each deployment’s own snapshot. A display filter should not be required to discover another chain’s funds.

For treasury payout and allowance summaries, verify the vertical order within each chain row as well as the order between sections. The chain name, value and full-width recipient table each belong on their own line at desktop and mobile widths.

For a treasury chain row, give the value 8px below the chain and the table 16px below the value. Measure both gaps on desktop and mobile.

When a feed folds more events into one row, cut its pages by rows as drawn, not by the unit that was a row before. Test a page of folded rows; do not lean on "load more" to hide a short page. A selected field added to a cached API response is missing from copies cached before the deploy: check the route's stale window.
