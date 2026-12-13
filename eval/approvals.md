> **Synthetic evaluation document.** Written for the Reckon PRD-parser evaluation set. Ledgerly is a fictional product; the people, numbers and dates are invented.

# PRD: Multi-step spend approvals

Product: Ledgerly (invoicing and supplier payments)
Owner: Payments product team
Status: Draft v3, reviewed by engineering and design
Target general availability: 31 March 2027

## 1. Overview

Finance teams at mid-sized companies (50 to 500 employees) use Ledgerly to receive supplier invoices and pay them. Today any user with the Payer role can pay an invoice of any amount. Customers have asked for approval rules so that large or unusual payments need sign-off before money leaves the account.

Three of our five largest accounts told us they still export invoices to a spreadsheet and chase approvals over email. In the last quarter, 11 churned accounts named "no approval workflow" as a reason for leaving.

## 2. Goals and non-goals

### 2.1 Goals

- Let admins define who must approve which payments, based on amount, supplier and cost centre.
- Cut the median time from invoice received to invoice approved from 4.2 days to under 2 days.
- Give auditors a complete record of who approved what, and when.

### 2.2 Non-goals

- Purchase orders and three-way matching. These are planned for a later release.
- Approvals for employee expense reimbursements.
- A native mobile app. Approvers will use the responsive web app and email.

## 3. Users

- **Admin**: sets up approval policies. Usually the finance controller.
- **Approver**: approves or rejects payments. Often a budget holder outside the finance team.
- **Payer**: submits invoices for payment, as today.
- **Auditor**: read-only access to the approval history, often an external accountant.

## 4. Requirements

### 4.1 Approval policies

4.1.1 Admins must be able to create an approval policy with one or more steps. Each step names an approver (a person or a role), and a step must be completed before the next one starts.

4.1.2 A policy applies to a payment when all of its conditions match. Supported conditions: amount above a threshold, supplier is in a list, cost centre is in a list.

4.1.3 When more than one policy matches a payment, the policy with the highest amount threshold wins. If two matching policies have the same threshold, TBD.

4.1.4 Admins should be able to preview which payments from the last 90 days a policy would have matched before they turn it on.

4.1.5 Changing a policy must not affect payments that are already waiting for approval; they finish under the policy that was in force when they were submitted.

### 4.2 Approval inbox

4.2.1 Approvers must see a list of the payments waiting for their decision, sorted by due date, showing supplier, amount, cost centre and the invoice PDF.

4.2.2 An approver must be able to approve or reject a payment. A rejection requires a comment, which is shown to the payer.

4.2.3 Approvers should be able to approve up to 50 payments at once from the list.

4.2.4 An approver must not be able to approve a payment they submitted themselves.

4.2.5 Approvers can delegate their approvals to a colleague for a date range, for example while on leave.

### 4.3 Notifications

4.3.1 The system must email the approver when a payment reaches their step, with a link that opens the payment directly.

4.3.2 The system should send a daily digest at 09:00 in the approver's time zone listing everything still waiting for them.

4.3.3 If a step has been waiting for more than 3 working days, the system must notify the admin. Maybe also the payer?

4.3.4 Slack, Microsoft Teams, etc. are out of scope for the first release, but we should build the notification service so that new channels can be added without changing the approval logic.

### 4.4 Audit log

4.4.1 Every approval, rejection, delegation and policy change must be recorded with the user, a timestamp and the before and after values.

4.4.2 Auditors must be able to filter the log by date range, user, supplier and policy, and export the filtered log to CSV.

4.4.3 Audit entries must be immutable. Retention period: 7 years, or whatever the customer's jurisdiction requires?

### 4.5 Permissions and settings

4.5.1 Only admins can create, edit or delete approval policies.

4.5.2 A workspace setting must let admins turn approvals off entirely, in which case payments behave as they do today.

## 5. Milestones

| Milestone | Scope | Date |
|---|---|---|
| M1 Private beta | Approval policies (4.1), approval inbox (4.2), approver emails (4.3.1) | 15 February 2027 |
| M2 General availability | Everything in section 4 | 31 March 2027 |

Ten design-partner accounts have agreed to join the private beta.

## 6. Success metrics

- Median invoice-to-approval time under 2 days for accounts with approvals turned on, measured 60 days after general availability.
- At least 40% of accounts with more than 100 employees turn approvals on within 90 days of general availability.
- No increase in payment-related support tickets per account.

## 7. Open questions

- Should approvers be able to edit the amount before approving, or only approve or reject?
- Do we need an approval limit per approver, for example a budget holder who can approve up to $10,000?
