/**
 * The page builder's own form provider's id, in a module of its own so the
 * usage index can read it without importing the providers' registry.
 *
 * @module forms/simple-provider
 */

/**
 * The page builder's own provider, which a block without a picked form uses:
 * its fields are the block's own. Reserved, so a block's stored reference
 * to it can never reach another plugin's.
 */
export const SIMPLE_FORM_PROVIDER = "simple";
