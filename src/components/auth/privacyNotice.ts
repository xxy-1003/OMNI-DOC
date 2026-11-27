/**
 * The AI privacy notice (NR15.9, NR15.30, design 16.7). The wording lives here and nowhere else.
 * It is taken from the verified terms report of the spec folder and claims nothing beyond
 * what that report supports: no promise that Google never sees or stores content, no claim of
 * privacy from Google beyond its own statements. It never names the model.
 *
 * Shown: at sign-up, before the first AI use of an account in this browser (hosted mode only),
 * on /privacy, in the account menu and from the chat dock.
 */

/**
 * Bump this whenever the wording changes in substance. Everyone is then asked again before
 * their next AI request.
 */
export const PRIVACY_NOTICE_VERSION = "2026-11-28.1";

// OWNER MUST CONFIRM PAID TIER AND BILLING BEFORE RELEASE (T13.14)
// This sentence is true only if the key's project is on the paid tier with active billing.
// If the owner cannot confirm that, the sentence must be changed or removed before release.
const PAID_SERVICE_SENTENCE =
  "We use Google's paid service, under which Google states that it does not use this content to improve its products.";

// OWNER MUST CONFIRM PAID TIER AND BILLING BEFORE RELEASE (T13.14)
// Same condition as above, short form.
const PAID_SERVICE_SENTENCE_SHORT = "We use Google's paid service, and Google states that it does not use this content to improve its products.";

/** The full notice: five sentences, in plain words. */
export const PRIVACY_NOTICE_TEXT = [
  "When you use AI features in OMNI, the text of your document and your instructions are sent to Google to produce the result.",
  PAID_SERVICE_SENTENCE,
  "Google states that it keeps prompts and responses for a limited period to detect abuse and meet legal requirements, and that this data may be processed in any country where Google operates.",
  "AI output can be wrong, so please check it before you rely on it.",
  "You must be 18 or older to use OMNI, and you should not submit information you are not allowed to share with a service provider.",
].join(" ");

/** A short summary for dialogs. Same claims as the full notice, fewer words. */
export const PRIVACY_NOTICE_SHORT = [
  "AI features send your document text and your instructions to Google.",
  PAID_SERVICE_SENTENCE_SHORT,
  "Google keeps them for a limited period for abuse detection and legal reasons, and may process them in any country where it operates.",
  "AI output can be wrong. You must be 18 or older. Do not submit information you may not share.",
].join(" ");

/** Label of the acknowledgement checkbox that must be ticked before an account is created. */
export const PRIVACY_ACK_LABEL = "I have read this notice and the terms.";

/** Title of the notice dialog and page. */
export const PRIVACY_NOTICE_TITLE = "AI and your privacy";
/** Label of the account-menu item and the chat dock link. */
export const PRIVACY_NOTICE_LINK_LABEL = "AI privacy notice";
export const PRIVACY_ACCEPT_LABEL = "I understand, continue";
export const PRIVACY_CANCEL_LABEL = "Cancel";
export const PRIVACY_CLOSE_LABEL = "Close";

/**
 * PLACEHOLDER link to the terms and privacy policy. The owner must supply the real address
 * before release (open item, T13.8 report).
 */
export const TERMS_URL = "/terms";
export const TERMS_LINK_LABEL = "Terms";
/** Link text to the stand-alone notice page (/privacy). */
export const PRIVACY_PAGE_LINK_LABEL = "AI privacy notice";
