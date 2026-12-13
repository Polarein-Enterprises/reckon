> **Synthetic evaluation document.** Written for the Reckon PRD-parser evaluation set. The company, sites, systems and volumes are invented.

# Returns triage console: requirements

| | |
|---|---|
| Owner | Warehouse operations |
| Status | Approved for build |
| Users | Returns associates (about 40 across two sites), shift leads, finance analysts |
| Target | Live at the Leeds site by 30 June 2027; the Rotterdam site follows |

## Background

Customer returns arrive at the Leeds warehouse at about 1,800 parcels a day. Associates open each parcel, look the order up in three different systems and record the outcome in a shared spreadsheet. Refunds wait an average of 6 days after the parcel arrives, and finance cannot reconcile refunds against stock without a day of manual work each week.

The console replaces the spreadsheet and the three look-ups with one screen per parcel.

## Scope

The console is an internal web app used on desktop workstations with a USB barcode scanner. It is not used by customers.

### Functional requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-1 | Associates scan the return label barcode and the console shows the matching order, customer and items. | Must |
| FR-2 | Associates record a condition grade for each item: A (resell as new), B (resell as open box), C (refurbish) or D (dispose). | Must |
| FR-3 | Grade A and B items are put back into available stock in the warehouse management system (WMS) within 5 minutes of grading. | Must |
| FR-4 | The console triggers the customer refund through the payments API once every item in the return has a grade. | Must |
| FR-5 | Associates can attach up to 5 photos per item from a webcam. | Should |
| FR-6 | Shift leads see a live dashboard of parcels received, graded and waiting, and the average handling time per associate. | Should |
| FR-7 | Returns with no matching order go to an exceptions queue that shift leads work through. | Must |
| FR-8 | Finance analysts can export a daily reconciliation file listing refunds and stock movements. | Must |
| FR-9 | The console reads the Dutch-language return labels used at the Rotterdam site. | Could |

### Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | Scanning a label shows the order in under 1 second for 95% of scans. |
| NFR-2 | Associates sign in through the company's existing Okta single sign-on. |
| NFR-3 | Every grade change is logged with the associate, the time and the previous value. |
| NFR-4 | The console keeps working for at least 30 minutes when the WMS is unreachable and replays the stock updates when it comes back. |

## Acceptance criteria

**AC for FR-1 (scan)**

- Given a valid return label, when the associate scans it, then the order number, customer name and item list appear.
- Given a label that has already been processed, when it is scanned, then the console shows a warning with who processed it and when.

**AC for FR-4 (refund)**

- Given every item in a return has a grade, when the last grade is saved, then exactly one refund request is sent.
- Given the payments API returns an error, then the refund is retried with backoff, and after 3 failed attempts it appears in the exceptions queue.

**AC for FR-7 (exceptions)**

- Given an unmatched return, when the shift lead searches by customer email or name, then candidate orders from the last 120 days are listed.

## Integrations

| System | Direction | Notes |
|---|---|---|
| Order management (OMS) | Read | Order lookup by return label ID |
| WMS | Write | Stock updates; the vendor API allows 10 requests per second |
| Payments API | Write | Refund requests; every request carries an idempotency key |
| Okta | Sign-in | Existing company tenant |

## Rollout

1. Pilot with 5 associates on one shift at Leeds, for 2 weeks.
2. All Leeds shifts, by 30 June 2027.
3. Rotterdam, date to be confirmed after the Leeds review.

## Out of scope

- The customer-facing returns portal, which the e-commerce team owns.
- Generating carrier labels.

## Open questions

- Who signs off grade D disposals: the shift lead or a site manager?
- Do we keep item photos after the refund is paid, and for how long?
- Should associates see their own average handling time on the dashboard?
