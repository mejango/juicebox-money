/** The one name each ruleset field carries on every surface: create, Edit rules, the Rules tab. */
export const RULESET_LABELS = {
  duration: 'Duration',
  /** A duration of zero: the rules last until the owner changes them. */
  flexible: 'Flexible',
  ruleChangeDeadline: 'Rule change deadline',
  noDeadline: 'None',
  issuance: 'Issuance',
  issuanceCut: 'Issuance cut',
  reservedTokens: 'Reserved tokens',
  cashOutTax: 'Cash out tax',
  creditTransfers: 'Credit transfers',
  ownerMinting: 'Owner can create tokens without payment',
  setTerminals: 'Change payment terminals',
  setController: 'Change controller',
  terminalMigration: 'Migrate payment terminals',
  customToken: 'Set a custom token',
  addAccountingContext: 'Accept more tokens',
  addPriceFeed: 'Add price feeds',
} as const
