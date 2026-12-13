# Activity share links, link-icon Share, signal chip

## Plan refinement

- **Objective:** Each feed row gets a link icon beside its chip that opens a share sheet (card plus ShareActions, like the shop item's), and its link lands on the project with that row open. Share in the header and the shop dialog becomes the link icon; a signal reads "signaled support" with "By <actor>". Success: unit tests on the link, browser tests green, CI green.
- **System fit:** Link scheme (new `activity-link.ts`, shaped like `shop-item-link.ts`), then a by-tx indexer read (bendystraw), then three consumers: the row's share sheet, the landing modal, and crawler metadata plus the OG card route. Unaffected: payments, the feed's paging and filters.
- **Reuse and simplicity:** Reuse `ShareActions`, `ModalShell`, `CARD_DESIGN_VERSION`, the project-og card layout, `getShopItemPreview` for bought-item art, `memoMedia` for a note picture, `combinedActivityParts` and the feed's `Row`. New: one link module, one indexer read, one share-sheet component, one `LinkIcon`.
- **Evidence and unknowns:** Bendystraw accepts a `txHash` filter (checked live). A row is one transaction on one chain, so `<chainId>:<txHash>` names it. Unknown: jango's preferred card wording; the card states amount, chip and actor.
- **Verification:** vitest for the link parse and href; the component and browser suites; tsc, lint, transaction check, knip, budgets, build, Playwright.
- **Resource budget:** jbm first on one branch; revnet and Juicescan follow after jango approves on prod. Replan if the card needs data the indexer doesn't hold.

## Work
- [x] LinkIcon; header and shop-dialog Share as the icon
- [x] Signal chip "signaled support", "By <actor>"
- [x] activity link module, by-tx read, row share sheet, landing modal
- [x] metadata and OG card for an activity link
- [x] gate
- [x] Rounded feed item art; Heroicons photo icon on the note's picture button

## Review
Gate: tsc, lint, wallet/transaction/source checks, knip, vitest 3993, build, budgets (raised: /[urn] 558, /create 415.5, all scripts 2013), Playwright 107. The landing dialog is a lazy chunk loaded only for `?activity=` links. With Share an icon, the header actions fit in one row on every phone width tested.
