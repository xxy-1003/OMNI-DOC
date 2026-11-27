# Gemini API tier and terms verification report

Date read: 2026-11-28 (system date). Official pages only. Content paraphrased. Nothing was sent to the Gemini API; no `.env` file or key was opened.
The server's configured model belongs to the **Gemini 3.5 Flash-Lite** family (read from `server/src/services/ai.ts`; id not reproduced here).

Sources:
- [S1] Gemini API Additional Terms of Service, effective 2026-03-23: https://aistudio.google.com/docs/terms (ai.google.dev/gemini-api/terms redirects here)
- [S2] Pricing: https://aistudio.google.com/docs/pricing (ai.google.dev/gemini-api/docs/pricing redirects here)
- [S3] Rate limits: https://aistudio.google.com/docs/rate-limits
- [S4] Available regions: https://aistudio.google.com/docs/available-regions

## Free tier vs Paid tier

| Topic | Free tier (Unpaid Services) | Paid tier (Paid Services) |
|---|---|---|
| What counts | Unpaid quota in the Gemini API, and direct AI Studio use [S1]. | Gemini API access through a Cloud project with an active billing account [S1]. |
| Content used to improve Google products | Yes. Prompts and responses are used to provide, improve and develop products and ML technologies [S1][S2]. | No. Prompts and responses are not used to improve products. Processing follows Google's data processing addendum for processor products [S1][S2]. |
| Human review | Yes. Reviewers may read and annotate input and output. Google says it disconnects the data from the account, key and project first [S1]. | Not stated for Paid Services. **Could not verify** whether any human review occurs under abuse monitoring. |
| Retention | Not stated as a period. | Prompts and responses are logged for a "limited period", only for abuse detection under the Prohibited Use Policy, safety, and legal disclosures [S1]. **Could not verify** the number of days. Grounding with Search adds 30-day storage [S1] (OMNI should not use it). |
| Processing location | Not stated. **Could not verify.** | Data may be stored transiently or cached in any country where Google or its agents have facilities [S1]. No region pinning is stated. |
| Rate limits (configured model family) | Free tier exists. [S3] says limits are per project and viewable only in AI Studio. **Could not verify** the RPM/RPD for this model, because the public page doesn't list them. | Tier 1 needs only linked billing. Tier 2 needs $100 paid plus 3 days. Tier 3 needs $1,000 plus 30 days [S3]. Per-model RPM/RPD are not published on the page. **Could not verify.** Spend limit per 10 minutes: Tier 1 $10, Tier 2 and 3 $200 [S3]. Cumulative billing caps: Tier 1 $250, Tier 2 $2,000 [S3]. |
| Price per 1M tokens | Free of charge [S2]. | Input $0.30 (text/image/video/audio). Output $2.50, which includes thinking tokens [S2]. Context caching $0.03 (not used by OMNI). |
| Public consumer-facing app | Not allowed in the EEA, Switzerland or UK (Paid only there). Elsewhere the terms call the service for professional or business use, "not for consumer use" [S1]. Apps likely to be accessed by under-18s are prohibited on any tier [S1]. | Same business-use and age rules apply [S1]. Offering the app to end users is permitted, with the restrictions below. |
| Disclosures required | The terms say not to submit sensitive, confidential or personal information [S1]. Users must be told their content goes to Google and may be reviewed. | Not specified in [S1] beyond complying with applicable law. See notice below. |

Other terms that apply to both tiers [S1]:
- API Terms plus the Prohibited Use Policy. Do not bypass safety features.
- Operators must be 18+. API clients must not be directed at, or likely to be accessed by, under-18s.
- Access and client availability only within an [available region](https://aistudio.google.com/docs/available-regions) [S4]. The list is long; it was not checked country by country.
- No use in clinical practice or medical advice.
- Generated content: Google claims no ownership. The operator is responsible for use and for attribution required by law.
- Output may be inaccurate. Do not treat it as professional advice.
- Paid-tier price changes take effect 30 days after posting [S1].

## Implications for OMNI

- The free tier lets Google use submitted content to improve its products, and human reviewers may read it. It is **NOT suitable for user documents** and must not back a public launch (outside EEA/CH/UK it is allowed technically, but unsuitable on privacy grounds).
- **Recommendation:** run the public site on the **paid tier** (billing-enabled Cloud project), with a billing alert and a quota cap or budget limit. Paid-tier logging for abuse monitoring still exists, so OMNI must not promise that Google never sees or stores content.
- The terms call the API a service for professional or business use, not consumer use. Whether a general public document tool fits that is a legal question. **Could not verify**; the owner should confirm.
- The 18+ rule means OMNI should state an 18+ requirement and avoid youth-directed marketing. It also needs a user-facing statement and ideally an age/terms acceptance.

## Proposed privacy notice wording (5 sentences)

"When you use AI features in OMNI, the text of your document and your instructions are sent to Google's Gemini API to produce the result. We use Google's paid service, under which Google states that it does not use this content to improve its products. Google states that it keeps prompts and responses for a limited period to detect abuse and meet legal requirements, and that this data may be processed in any country where Google operates. AI output can be wrong, so please check it before you rely on it. You must be 18 or older to use OMNI, and you should not submit information you are not allowed to share with a service provider."

(Only the "paid service" sentence depends on the owner confirming billing is active.)

## Owner checklist (confirm personally in Google AI Studio / Cloud Console)

- [ ] The project used by the server key shows a paid tier (Tier 1 or higher) on the AI Studio Projects page.
- [ ] Cloud Billing is linked and active for that project.
- [ ] The project's actual RPM/RPD for the configured model in AI Studio's rate-limit page, compared with expected public traffic.
- [ ] No data-sharing or "improve products" setting is enabled for the project (no such setting is documented; confirm the project is not treated as unpaid).
- [ ] A budget and billing alert is set (for example 50/90/100%), and a quota or spend cap is configured.
- [ ] The API key is restricted (API restriction to Generative Language API; server-only use; never shipped in the browser bundle) and rotated if ever exposed.
- [ ] The owner is 18+ and the deployment region(s) are in the available-regions list.
- [ ] Billing contact and legal review of the "business use" wording are done.

## Open questions (could not verify)

1. Exact retention period for Paid-tier abuse logging. The terms say only "limited period".
2. Whether human review applies to Paid-tier abuse-monitoring logs.
3. Per-model RPM/RPD and TPM for the configured model by tier. They are shown only inside AI Studio.
4. Whether any control exists to restrict processing to a region.
5. Whether a free public document tool counts as "consumer use" under the business-use clause.
6. Whether EEA/UK visitors need extra notices (e.g. GDPR). Outside this report's scope.
