# Community items (Croptop posts) on juicebox.money

Requested by jango on 2026-12-12. Anyone can add a shop item to a project, in a category of its own. They set the price, the supply and a split % that comes back to them, and they buy the first copy. The owner enables this from the Shop tab. Community items show as a second row in the Overview shop strip and as their own section in the Shop tab. This work builds jbm on an isolated branch as a deploy candidate. revnet.money and Juicescan follow in lockstep once jango has reviewed it.

## Plan refinement

- **Objective:** A shopper can post an item on a project that allows it, through one reviewed payable transaction (`CTPublisher.mintFrom`). The owner can turn it on or off with one reviewed batch per chain. Community items stay apart from the owner's items in both surfaces. Success means:
  - unit tests prove the exact calldata, value and partition;
  - an anvil fork run proves enable, then post, then the tier exists with the poster holding copy one;
  - CI is green on the PR.
  - jango's open preferences are listed under "Review" below. They are not decided here.
- **System fit:** The chain runs: shop read (`readShop`/`useShop721`, unchanged), then a partition by category (new, in `src/lib/community-items.ts`), then the surfaces (PayPanel strip, ShopTab), then the prepared action (builders in the same module), then authority (the owner's Safe-aware check in ShopTab; anyone may post), then execution (`useReviewedAction` for a post, `useProjectBatchRun` for enabling), then invalidation of `shop721QueryKey` / `shop721Media`. Unaffected: the pay/checkout path, the owner's add-items flow, launch, and the activity feed. A community tier is an ordinary tier, so buying copies two and later goes through the existing cart.
- **Reuse and simplicity:** Reuse the existing pinning, cart, reviewed-call and permission helpers, and add one owning module.
  - Reused as-is: `pinItemMedia`, `jbCenterIpfs.pinJson`, `cidV0ToBytes32`, `exactUnits`, `NftCheckoutCard` and the cart, the `MintShopItemModal` reviewed-call pattern, `buildSetPermissionsTx`, `hasPermissions`, and the ShopTab owner check.
  - One new module owns the category, the address, the ABI subset, the partition, the quote and the builders.
  - No SDK release now. The module is marked for the SDK at its next planned release, following the memo-media precedent.
- **Evidence and unknowns:** The contracts were read at known commits; the revnet limit is verified in source; jango's preferences stay open.
  - Contracts were read at croptop-core-v6 98f4a02. CTPublisher is `0xcbc84cf9b0293efe3ac7dd1bea128a404f2e6a1c` on all eight chains (deploy-all deployments).
  - Revnets: REVOwner cannot grant the publisher after launch (REVOwner.sol:678/851, JBPermissions.sol:85-104). So a revnet can enable only if it was launched with Croptop posts. This is verified in source, not on a live revnet.
  - The USD-to-ETH quote depends on JBPrices at send time.
  - Unknown: which projects jango wants first, and the copy.
- **Verification:** Unit tests on calldata and partition, one anvil fork proof, and the full jbm gate.
  - vitest: partition, quote (same-currency and converted), builder calldata and value (`wallet-action:` tests per transaction:check), and the permission merge keeping existing ids.
  - An anvil fork script, run against the module's builders on a live V6 project.
  - The full jbm gate: tsc, eslint, vitest, build:browser, budgets, knip, Playwright, transaction:check.
- **Resource budget:** jbm only, one module and two modals, with replanning only on a structural gate failure.
  - Research is done (three briefs). Build jbm only. One module plus two UI components plus edits to PayPanel and ShopTab.
  - The fork test is the single end-to-end proof.
  - Replan if the review decode, transaction-coverage gate or budgets force a structural change.

## Work items

- [x] `src/lib/community-items.ts` (category, publisher, partition, status type) and `community-items-calls.ts` (reads, quote, builders), split so the Overview loads only the light part
- [x] Unit tests for the module and both wallet actions; transaction-sites records and coverage rows
- [x] PayPanel strip: owner row, plus a "Community" row
- [x] ShopTab: owner items and chips exclude community; a "Community" section with "+ Add an item" and the owner's Turn on / Settings
- [x] `PostCommunityItemModal`: picture, name, description, price, supply, your share; the review shows the first copy, the Croptop fee and the total
- [x] `CommunitySettingsModal`: turn on (with the merged publisher grant when missing), save, turn off, on the chain being viewed
- [x] Feed: a post's pay reads "Via Croptop"
- [x] Anvil fork proof on Base project 8 (USD-priced shop): grant, open, post, tier in category 100 with a 25% split, duplicate guard, viewer authority, close, post reverts
- [x] Independent review: payment math verified exact; fixed the upload race, the swallowed settings error, the oversize price, identical re-posts, and Safe signers seeing a switch they could not use
- [x] Full gate, PR (deploy candidate, not merged)

## Review

The fork proof and the gates pass. The open questions for jango are in the PR body.
