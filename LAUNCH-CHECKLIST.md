# Launch checklist

What must be true before Buddy Loans takes real applications. Tick items only once they are done and checked. See `legal/pricing-review/REVIEW-PACK.md` and `supabase/README.md` for detail.

## 1. Legal and regulatory (owner and attorney)

- [ ] NCR registration as a credit provider obtained; NCRCP number recorded.
- [ ] Legal entity, CIPC registration and VAT status confirmed.
- [ ] Attorney's signed pricing opinion received (interest, initiation fee, service fee, VAT).
- [ ] Prescribed pre-agreement quote and credit agreement forms drafted and approved.
- [ ] Affordability assessment and credit bureau enquiry process approved, with a bureau agreement in place.
- [ ] Debit-order (mandate) and payout provider contracted and approved.
- [ ] Information Officer registered with the Information Regulator.

## 2. Website content (blocks the production build)

`npm run build` fails on Vercel production while any `data-legal-placeholder` marker remains in `dist/*.html`. Preview builds only warn.

- [ ] `dist/privacy.html`: every placeholder replaced with attorney-approved wording.
- [ ] `dist/terms.html`: every placeholder replaced with attorney-approved wording.
- [ ] `dist/index.html` footer: NCR number, legal entity, registration number and complaints contact filled in.
- [ ] The "final pricing is still being reviewed" note on the home page updated once pricing is approved.

## 3. Pricing in code

- [ ] Approved pricing implemented once, server-side (SQL), using cents and actual loan dates; the current flat formula in `dist/dashboard.js` (`calculateEstimate`) and `buddy_admin_send_offer` replaced.
- [ ] Dashboard estimate reads from the server calculator instead of its own formula.
- [ ] Approved worked examples checked against both the SQL and the dashboard.
- [ ] Repayment, early settlement statement and default handling in place.

## 4. Supabase project (dashboard settings)

- [ ] All migrations in `supabase/README.md` applied in order; last applied file recorded.
- [ ] Auth → Hooks: **Before User Created** set to `public.buddy_before_user_created`.
- [ ] Auth → URL Configuration: Site URL and redirect URLs changed from the preview address to the production domain.
- [ ] Auth → Emails: custom SMTP configured (the built-in sender's limits are too low for real users); confirmation and reset email templates branded and tested.
- [ ] Email confirmation on; minimum password length 12.
- [ ] Every staff account has TOTP enrolled and a role in `private.buddy_admin_memberships`.
- [ ] Database backups (point-in-time recovery) enabled on a paid plan.
- [ ] Retention and deletion procedure for documents agreed and scheduled.

## 5. Vercel and domain

- [ ] Production domain connected; HTTPS active.
- [ ] `BUDDY_SUPABASE_URL` and `BUDDY_SUPABASE_PUBLISHABLE_KEY` set for Production and Preview.
- [ ] All work committed and pushed to `main`.
- [ ] Error monitoring chosen and added (its domain must be added to the CSP in `vercel.json`).

## 6. Final checks on the production domain

- [ ] Sign up with an `@spu.ac.za` address; confirmation email arrives; non-SPU address is rejected.
- [ ] Password reset works end to end.
- [ ] Document upload, application submit, staff review, offer, acceptance and mandate steps work with a test student.
- [ ] `/admin` refuses access without a staff role and MFA.
- [ ] Browser console shows no errors on `/`, `/dashboard`, `/admin`, `/privacy`, `/terms` and a missing page (404).
