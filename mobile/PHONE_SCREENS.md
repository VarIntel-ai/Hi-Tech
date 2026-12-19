# Phone screens: what is done

Record of the screens made to work on a phone (below 768 px wide). Tablets and computers keep the normal layout.
Nothing here is committed yet (branch `Shreyank_Mobile_Development`).

How phone screens work, in short:
- Lists show as **cards** that load 30 at a time ("Load more"), not wide tables.
- Bill / order / challan **lines** show as cards; tapping one opens it in a panel that slides up from the bottom (a "sheet").
- Waiting items (open order lines, pending challans, etc.) are cards: **tap to add**.
- Save buttons stay at the bottom of the screen, above the phone's bottom bar.
- Excel / CSV export and upload buttons are hidden on phones.

Checked at Pixel 7 size (Playwright), on the DEMO company: every page below has no sideways scrolling and no page errors.

## The main flow (customer → challan → order → production → bill → stock)

| Step | Screens done on phone | Checked on 18 Dec 2026 |
|---|---|---|
| 1. Customer onboarding (masters) | Parties (customers/suppliers), Items, Rate list, Units and every other master: card list + search, full-page form with Back and a sticky Save | Parties 8, Items 18, Units 3 (Rate list has no data in DEMO) |
| 2. Challan (gate) | Gate entry list + entry (tap order lines, qty sheet), Job work receipt (57F4 challan) list + lines sheet, Pending challans, Job work register, Job work stock, Issues, Item merges, "Take photo of bill" | All lists and new/open pages; photo checked on the emulator camera |
| 3. Order | Order list (search, status), order editor with line cards + sheet (item, qty, rate, discount, per packet, delivery date) | 6 open orders, line sheet opens |
| 4. Production line-up | Production plan (plan cards, "Plan now" sheet, "Make work orders" button), Material needed / shortage, Work orders (list + line sheet), Production entries (tap open work-order lines; made/rejected/hours/machine/operator sheet; reasons), Quality: pending, inspect form (big inputs, OK / Not OK), done list, held parts | Plan 27, shortage 17, work orders, entries 30, QC pending 1 / done 30 / held 1 |
| 5. Billing | Bill list, bill editor (lines sheet, total on its own row in the save bar), job-work annexure as cards, posted bill items as cards, E-way bill list + detail goods + new e-way bill item sheet, E-invoice list + detail items + new e-invoice item sheet | Draft #379, posted #380, 378 e-way bills, 379 e-invoices; both item sheets open |
| 6. Inventory | Stock summary (search + cards), Daily stock register (card per item with each day's in/out), Sales register, Outstanding (receivables / payables) | Stock 40, daily register 38, sales register 23, outstanding 5 |

## Done earlier (outside the main flow)

- App shell: company-code screen, sign-in (30 days in the app, separate from the website), Home for phones, bottom bar, Back button.
- Despatch: packing lists, Autopack / Expire, planning, DI and monthly schedules, reports.
- Purchase: orders + approval, material receipts (MRN), purchase bills, indents and pending indents, returns, suppliers, incoming inspection.

## Done on 19 Dec 2026 (the leftovers)

- Credit/debit note screen: already fine on a phone (it uses the same line panel as bills).
- Production register and Plan vs actual: cards (tap to open the entry / work order).
- Accounts: cash, bank and journal voucher lists (cards, load more), voucher lines in a panel, "Adjust against bills" pop-up with one box per bill, ledger statement, trial balance, bank reconciliation (cleared date on each card).
- GSTR-1 (B2B invoices and HSN summary as cards), Users (cards), Audit log (cards, load more).
- "Get IRN from a posted bill" and "Change challans" pop-ups: cards with big boxes and buttons.
- Management dashboard: already stacked for a phone; no change needed.

## Welcome dashboard (19 Dec 2026, first draft)

- App only: after sign-in, and each time the app starts, it opens `/welcome` (screens/home/AppWelcome.tsx) before Home. The website never goes there.
- Shows: greeting and company, how the day stands, the month's sales with a target ring and 30-day line, tiles (bank and cash, received, overdue, customer parts in plant, processed, low stock), top 3 "Needs attention", the plant's last 14 days as bars. Each figure opens its screen. Big "Enter VarIntel" button at the bottom.
- Uses the same data as the website dashboard (GET /home/), so each person only sees what their role allows.
- Every card the role allows always shows, with a plain line when it is zero ("No bills yet this month", "Nobody is late"); "All clear" when nothing is pending. Tap the company name to switch company.
- Status bar icons follow the screen (platform/NativeBridge.tsx, SystemBarColours): white on the dashboard and the dark theme, dark on the light theme. Home in the app has a "Dashboard" card to open it again; back from there returns to Home.
- Checked: Pixel 7 and a small phone (no sideways scroll), the emulator (Enter opens Home; back on Home puts the app away).

## Not checked with real data

- Incoming inspection, Rate list, Debit/Credit notes, journal vouchers (DEMO has none).

## Still to do later

- Job work register draws every row at once (779 in DEMO): switch to "Load more" if it feels slow on a cheap phone.
- Production register / bank reconciliation also show every row for the period (94 and 137 in DEMO).

## Test app (.apk)

- Built with `mobile/build.sh dev`; copy in ~/Downloads/VarIntel-test.apk.
- Works on a real phone on the same Wi-Fi as the Mac: server address `http://192.168.1.9:8081` (the Mac's Wi-Fi address; it can change).
- The test server's .env lists 192.168.1.9 in DJANGO_ALLOWED_HOSTS for this.

## Questions saved for the user

1. Excel / CSV export and upload buttons are hidden on phones. Keep it that way?
2. App ID `ai.varintel.erp`: please confirm (it cannot change after the first Play upload).
3. The live server hitech.varintel.ai needs the new server changes before the app can sign in there.
4. When should this work be committed?

## Full flow check on a phone (19 Dec 2026)

The whole job-work flow was walked on a phone-sized screen (Pixel 7) in the DEMO company, by typing and picking in the app as a user would:

| Step | What was made | Result |
|---|---|---|
| 1. Customer | C190 Phone Flow Test Pvt Ltd, GSTIN 06AAACP1907Q1Z8 | Saved |
| 2. Item + rate list | PFT-BRK-01 Brake bracket - zinc plating, ₹3.50, part BB-2207 | Saved (rate list needed a fix) |
| 3. Customer order (PO) | CO/26-27/0007, PO PFT/PO/2026/01 | Saved; the rate came from the rate list |
| 4. Gate entry (customer challan) | GE/26-27/00494, challan PFT/DC/0001, 10,000 pcs | Saved; linked to the order line |
| 5. Job work receipt (type of work) | JR/26-27/00493, Zinc plating, rate ₹3 | Authorised; challan, F57 and vehicle filled from the gate entry |
| 6. BOM + work order | BOM 17 (part 1/pc from JWS, chemical from RMS) → WO/26-27/0082, lot PFT-L1, 10,000 | Approved |
| 7. Production entry | PE/26-27/00621: 9,950 made, 50 rejected (R01) | Posted, 9,900 good |
| 8. PDI | Check sheet 3 (coating 8–12 µm); inspection 362, 9,900 accepted | Saved; a reading outside the limits shows "Not OK" |
| 9. Bill | DPW/26-27/00380, 9,900 × ₹3.50, ₹40,887; annexure links JR/26-27/00493 | Posted |
| 10. E-way bill | 762257160370 (test provider), vehicle HR51AB1234 | Generated |
| 11. E-invoice (IRN) | IRN for DPW/26-27/00380 via E-invoice → New e-invoice → From a posted bill | Generated (test provider) |
| 12. Credit note | DPWCN/26-27/0001, return of 100 pcs into FGS, ₹413 | Posted |
| 13. Debit note | DPWDN/26-27/0001, rate difference ₹0.10 on 9,900, ₹1,168 | Posted |

Fixes made during the check:
- Rate list: "Valid from" now starts as today (saving failed without it).
- BOM list, BOM materials and check-sheet checks: phone cards with a pop-up sheet. Before, these were wide tables, and on a phone the "Add" buttons appeared twice.
- Production entry: the reasons pop-up goes back to the line sheet after closing, and "pcs"/"hours" stay beside the box.
- Bill: the "Fill from customer order" pop-up uses cards on a phone. It now also fills the PO date (server + web + app).
- Bill: the "No e-way bill yet" hint was squeezed to a sliver on phones.
- E-invoice "From a posted bill": warns and disables "Get IRN" when e-invoicing is off for the company. Before, it failed only after pressing.
- E-invoice detail: on a phone the details sit below the QR, so the Ack no. no longer runs into the Ack date.
- Credit/debit note: a new "Copy the bill's items" button after picking "Against invoice". For a rate difference the rate starts at 0. This is on the web too.

Things to know:
- A work order needs an approved BOM for that item at that process.
- Ticking "Production needs QC inspection" on the item is what sends its production to PDI.
- DEMO has e-invoicing off (HT1 and HT2 have it on). For the IRN test it was switched on, then switched back off.
- Test records above are in DEMO only.

## PDI sheet download, plating type and colour (19 Dec 2026)

Asked for after comparing the plant's paper PDI form (QA-F-005, zinc plating) with the app.
- Item master: new "Plating type" and "Colour" fields.
- Inspection: keeps its own challan / invoice no., plating type and colour. The finish comes from the item and can be changed per lot. The customer's open job work challans for the part show as tap-to-fill chips. All three can be filled or changed after saving (the "PDI sheet" card on the inspection page).
- "PDI sheet" button on a saved inspection: Print / Download PDF / Copy link (share on the phone). It is laid out like QA-F-005: customer, date, challan/invoice, plating type, colour, part no. (the customer's part no. when set), dispatched and sample qty, the specification, observations 1–5 (more columns if the check sheet asks for more samples), remarks OK / NOT OK, and Inspected / Checked / Approved by. A visual check prints its observation across the observation boxes.
- Production settings: "PDI sheet document no." is printed in the top corner. The company tagline (Company settings) prints under the name, e.g. the IATF line.
- Server: migrations masters 0011 and production 0003; API inspections/{id}/pdf/ and inspections/{id}/sheet-details/; test in tests/test_production.py.
- Not done (not asked): the Checked by / Approved by steps in the app (they print as blank signature boxes), and several parts on one sheet.

## Scan challan on gate entry (19 Dec 2026, screen only)

- New gate entry shows a "Scan the customer's challan" strip with a "Scan challan" button (web and app).
- It opens a sheet (phone) or dialog (desktop) with steps 1 Capture → 2 Check photo → 3 Review entry. The guard can "Open camera" (back camera) or "Upload a file" (JPG, PNG or PDF up to 10 MB; other formats get a clear message). There are tips for a clear photo, a preview to check it with Retake / Use this challan, and an "Auto-fill from the challan — Coming soon" panel listing what will be filled.
- The chosen challan is attached to the entry as its bill/challan copy when the entry is saved (existing bill-copy upload).
- Reading the challan and filling the form is the later server step (needs the AI provider decision).
- Files: frontend/src/screens/gate/ScanChallan.tsx, GateEntry.tsx, .scan-* styles in index.css.

## Seven plant roles (19 Dec 2026)

Administrator, Gate, Receiving supervisor, Production supervisor, Quality supervisor, Accountant, Plant head.
- Rights are defined in backend/apps/core/roles.py. `python manage.py setup_roles` creates them or resets their rights; it runs on every deploy (docker-entrypoint.sh, after migrate) and in seed_demo. Other roles are not touched.
- Each person saves their own work; only approvals pass on. Gate drafts the receipt, Receiving authorises it. Production supervisor approves work orders and BOMs. Quality decides PDI and held parts and approves check sheets. The Accountant posts and handles bills, IRN, e-way bills, notes and inventory. The Plant head can do any approval but not users or company settings.
- Checked:
  - tests/test_plant_roles.py runs the whole flow with one person per role (customer → PO → gate → receipt → BOM/WO/production → check sheet/PDI/PDI sheet → bill → IRN → e-way bill → CN/DN), plus checks that roles cannot do each other's work.
  - Every menu screen was opened as each role in the app, with no "not allowed" errors. One gap was found and fixed: Gate needed view-only access to indents.
- Older roles (Billing clerk, Gate & stores, etc.) are kept and listed under "Older roles" on the Users screen. Billing clerk was also fixed: it can now see gate challans, which job work bills need.

## Look and feel polish (19 Dec 2026)

Phone-width only (app, and the website on a phone); desktop is unchanged.
- Screens slide in when opened, and slide the other way when going back (Tabs.tsx KeepAliveOutlet).
- Bottom sheets: they slide down when closed, have a grab bar, and close with a swipe down (Sheet.tsx useSwipeDown).
- Menu drawer: solid white with a shadow (the blurred blob behind it is fixed); the dark shade fades in.
- Bottom bar: a pill grows behind the active icon; Search lights up while search is open.
- Page headers: smaller icon and title, and the description is cut to 2 lines, so lists start higher.
- Buttons shrink a little when pressed, list cards rise in one after another, and messages drop in.
- Loading shows grey placeholder cards instead of plain "Loading…".
- Status text on cards (e.g. "4d waiting") no longer breaks onto two lines.
- Everything turns off when the phone's "reduce motion" setting is on.
- Styles: "Phone feel" block in index.css.

## Merged with main (19 Dec 2026)

origin/main (172 commits: organisations / SaaS, units, one header with one search, no screen tabs, new lists on
computers, NRGP challans, gate copies, green theme) merged into this branch. Computers show main's screens; phones
keep the card / sheet layouts, now on top of main's versions.
- Our database changes renumbered after main's: core 0040_session_tokens, masters 0019 (plating type, colour),
  production 0004 (PDI fields).
- Job work challan choosing: main's per-line `challan_picks` kept; our older JobWorkChoice removed (phones get
  main's picker as cards).
- Sign-in: per-device sign-ins (SessionToken) now also used by main's console, licence check and organisation moves.
- Seven plant roles: made in High Tech's organisation (the first); management dashboard right given by name
  (Accountant, Plant head); Accountant also gets NRGP challans; Administrator can add companies but not plants (as main).
- Main's rule kept: a job work receipt where everything arrived in full is authorised as it is saved; only short
  receipts wait for the Receiving supervisor.
- Fixed in main's code: purchase migration 0006 failed on a database with indents ("pending trigger events").
- Not yet on phones (computer only for now): order-line short close, purchase-order line close/reopen,
  returnable-goods card on receipts, gate register "by item" view; phone lists show only the working unit when
  several units are ticked.
- Checks: server tests 789 (28 fail the same way on main's own code here: organisation/console tests need
  production-like host settings); screen tests 30 pass; every main screen opened on phone and computer without errors.
