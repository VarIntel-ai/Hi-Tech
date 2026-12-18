# ERP replacement — billing first

Web replacement for the CMC ERP V5 desktop application, starting with sales and
billing for High Tech. Multi-company: each legal entity or registered unit
(e.g. High Tech Unit-I, Unit-II) is a company, and users are given access per
company.

- **Backend:** Django 5.2 + Django REST Framework, PostgreSQL
- **Frontend:** React 19 + TypeScript (Vite), served by nginx
- **Worker:** a background process for e-invoices, e-way bills and invoice emails
- **Everything runs in Docker Compose**

## Run it

Requires Docker Desktop (or any Docker with Compose v2).

```bash
python3 scripts/make_env.py      # creates .env with random secrets (once)
docker compose up -d --build
```

Open <http://localhost:8080>. Sign in as `admin` (superuser) or `billing`
(Billing clerk role). Their passwords are `SEED_ADMIN_PASSWORD` and
`SEED_BILLING_PASSWORD` in `.env`. Django admin (users, roles, company access)
is at <http://localhost:8080/admin/>.

| Service    | What it does                                                        |
|------------|---------------------------------------------------------------------|
| `db`       | PostgreSQL 17, data in the `pgdata` volume                          |
| `backend`  | Django API on gunicorn; runs migrations and the demo seed on start  |
| `worker`   | `manage.py run_automation --loop`: IRN, e-way bill, invoice emails   |
| `frontend` | nginx serving the React app and proxying `/api`, `/admin`, `/static` |

Useful commands:

```bash
docker compose logs -f worker                     # watch automation (emails print here in dev)
docker compose exec backend python manage.py createsuperuser
docker compose down                               # stop (data kept)
docker compose down -v                            # stop and DELETE the database volume
```

## Demo data is placeholder data

`seed_demo` creates **High Tech Unit-I** (`HT1`) and **Unit-II** (`HT2`) with
made-up addresses, GSTINs, bank details, items and customers, plus the
2026-27 financial year and number series. Replace the company details in
*Administration → Company settings* and load real masters before use. Set
`SEED_DEMO=0` in `.env` once real data is in.

### Demo company for showing the home screen

`demo_data` builds a separate company, **Demo Plating Works** (`DEMO`), with about
eight months of job-work plating history that ends today: customer challans, plating
and QC, job-work bills with e-way bills, chemical purchases, receipts and payments.
Everything is entered through the app's own API, so stock, books and challan balances
agree. Names, GSTINs and addresses are invented; e-invoices use the mock provider only;
demo customers have no e-mail, so nothing is sent.

```
docker compose exec backend python manage.py demo_data load            # about 2-5 minutes
docker compose exec backend python manage.py demo_data load --reset    # rebuild it with today's dates
docker compose exec backend python manage.py demo_data remove          # delete the DEMO company and all its data
```

Pick *Demo Plating Works* in the company switcher at the top of the menu. Removing it
touches nothing outside that company. The script is
`backend/apps/core/management/commands/demo_data.py`.

## What is built

| Old screen (menu code)            | New screen                         |
|-----------------------------------|------------------------------------|
| (none; home screen)               | Dashboard: attention list, sales, cash & dues, customer material (57F4), schedule pace, production, low stock; role-aware; `/api/home/` |
| Party master (S1014)              | Masters → Parties, with consignee addresses |
| Item master (S1009)               | Masters → Items                    |
| HSN master (S1070)                | Masters → HSN / SAC, with GST rates by date |
| Rate list (S5020)                 | Masters → Customer rate list (rate, discount, customer part no.) |
| Unit, Location (S1001, S1003)     | Masters → Units, Locations         |
| Customer order (S5001)            | Sales → Customer orders            |
| GST sales invoice (S5052 SB_GST)  | Sales → Sales invoices             |
| E-invoice / e-way bill screens    | Sales → E-invoice queue (automatic) |
| Debit/credit notes (S7055)        | Sales → Debit / credit notes       |
| Sales register (S7065), ageing, stock | Reports                            |
| GSTR-1 Excel export (S6039)       | Reports → GSTR-1 (portal JSON)     |
| Series (S1027), date locking, log audit | Administration                     |
| Gate Inward Entry (GATE)          | Gate & stores → Gate inward entry (all entry types, ticks the party's open order lines, bill copy upload) |
| Material Receipt Job Work + Auth  | Gate & stores → Material receipt (job work), with Authorise |
| Pending Challan Report (S3015)    | Gate & stores → Pending challan report (FIFO against dispatches, ageing) |
| Purchase/Job Order GST (S2029), P.O. Approval (S2021), Amendment (S2008) | Purchase → Purchase / job orders, Purchase order approval |
| Material Receipt Entry (S3003)    | Purchase → Material receipt (MRN), with Authorise |
| Pending MRN for Bill Pass (S7051) | Purchase → Pending MRN for bill pass |
| Purchase Bill Entry GST (S7048)   | Purchase → Purchase bills (GST), with accounting entry and payable |
| Item Wise Schedule Entry (S5033)  | Schedules & despatch → Monthly schedules (day-wise, 2 months tentative) |
| DI Schedule Entry (S5004)         | Schedules & despatch → DI schedule, with Excel import |
| Despatch Planning (S5032)         | Schedules & despatch → Despatch planning (DI vs packed vs invoiced, free stock) |
| Packing List Entry (S5016)        | Schedules & despatch → Packing lists (order/DI balance, stock, packets, weights, print) |
| Autopack (from Sales Bill)        | Schedules & despatch → Autopack (S5045): draft GST invoice from packing lists |
| Packing List Expire (S5054)       | Schedules & despatch → Packing list expire |
| Sale Schedule Performance (S5006) | Schedules & despatch → Schedule performance |

### Job work inward (from the High Tech screen recording)

1. **Gate inward entry.** Record the party's challan at the gate: entry type,
   challan/bill numbers, delivery mode, e-way bill, packets. Tick the party's
   open order lines the material is against and enter challan quantities.
   Attach a scan of the bill/challan.
2. **Material receipt (job work).** Pick the gate entry; its lines come across.
   Enter received and rejected quantities, job work rate, location and rack.
3. **Authorise** (Stores in-charge role). The accepted quantity enters stock and
   the gate entry is closed. Cancelling an authorised receipt takes it back out.
4. **Pending challan report.** Received, dispatched, rejected and balance per
   challan. Dispatches on posted sales invoices to the same party for the same
   item are matched oldest challan first; challans near GST's one-year return
   limit are highlighted.
5. **Job work invoice** (series BJ). Tick *Job work invoice* (ticked by itself
   for a customer with open challans). Saving the draft matches each line to the
   customer's challans, oldest first, and the invoice shows and prints an
   *Annexure - job work only*: 57F4 no. and date, received qty and value,
   despatched before, now, value and balance. Posting is refused when the
   challans don't cover the quantity. The print says JOB WORK INVOICE, has four
   copies (original for buyer, duplicate for transporter, triplicate for assessee,
   extra copy), the driver's name, payment due date and the e-way bill value
   (parts sent back + invoice total). Lines under the company name are set in
   company settings.

### Selling (schedule → DI → packing list → Autopack invoice)

1. **Customer order** with rate and quantity per packet. Quantity **0 means an
   open order** (no quantity limit), as in the old system.
2. **Monthly schedule** (S5033): quantity per item per day for the month, plus
   two months tentative. *Load items* copies the last schedule and open orders.
3. **DI schedule** (S5004): the customer's delivery instructions for a day: DI
   number, quantity, unloading time, despatch-by time. Import from Excel
   (Date, Item, Qty, DI No, Rem date; the item can be the customer's part no.).
4. **Despatch planning** (S5032): every DI with packed, invoiced and pending
   quantity and the free stock, earliest despatch first.
5. **Packing list** (S5016): pick the customer and location; open order lines
   show with balance, free stock and open DIs. Type quantities (or *Fill* one
   item oldest order first). The quantity cannot exceed the order balance, the
   DI balance, or the free stock (stock less other unbilled packing lists).
   Packets = quantity ÷ quantity per packet, rounded up.
6. **Autopack** (S5045): tick packed lines of one customer and location; a
   draft GST invoice is made at the order rates. Post it as usual (stock issue,
   accounts, e-invoice). Packing lists are billed whole; cancelling the
   invoice frees them again.
7. **Expire** (S5054) unbilled packing lines that will not go; they leave
   Autopack and free the order balance and stock. **Schedule performance**
   (S5006) compares the schedule with posted invoices for the month.

Not ported: barcode packing and ASN verification (S5059/S5060, one OEM's label
format), customer-portal DI text formats, and the schedule's BOM explosion into
work orders (comes with production).

### Buying (purchase order → receipt → bill)

0. **Suppliers (vendor master)** (Purchase → Suppliers). Everything on the
   vendor registration form PUR-F-01: group (30 groups) and category (running,
   dead, advances party …), type of organisation, MSME with Udyam no., two
   contact persons, factory address, quality certification, bank details
   (IFSC checked) and scanned documents (form, cancelled cheque, GST, PAN, MSME,
   quality certificates). *Blank vendor form* downloads PUR-F-01 as Excel with
   drop-downs; *Download filled form* fills it for a supplier; *Import filled
   form* reads a returned form (the client's own copy too) into a new supplier
   for checking before saving. New suppliers wait for approval; the purchase
   head approves (registration no., approved items, yearly audit), rejects or
   blocks. Orders to rejected or blocked suppliers can't be authorised.

1. **Purchase order** (Purchase role). Supplier, quotation, validity, items
   with type (goods / free of cost / service), quantity, rate, discount %,
   delivery days and ETA. GST is worked out as you type. Lines can be loaded
   from the old `PURCHASE_DATA` Excel layout, and *Upload Excel (multi)* on the
   list makes one draft order per supplier, order type and series from the
   `PURCHASE_DATA_MULTI` layout. Save the file as `.xlsx` first.
2. **Approval** (Purchase head). Authorise it; only authorised orders can be
   received against. *Amend* opens a new revision for changes; *Close short*
   stops further receipts. The printed order follows the old layout.
3. **Material receipt (MRN)** (Gate & stores). Pick the supplier (or the gate
   entry); open order lines show with their balance. Enter received and
   rejected quantities. **Authorise** (Stores in-charge) puts the accepted
   quantity into stock and closes the order when it is fully received.
4. **Purchase bill** (Accounts). Add lines from the supplier's unbilled
   receipts, enter freight/packing/insurance, TCS, TDS rate and round off so
   the totals match the paper bill. A bill rate that differs from the order
   must be ticked as accepted. **Post** books the purchase voucher (input GST,
   purchase, freight inward, TDS payable) and the amount payable to the
   supplier, which shows in Outstanding with `?side=P`.

### Accounts (cash, bank, journal, books)

- **Cash vouchers (S7003), bank vouchers (S7004), journal vouchers (S7002).**
  Choose the cash or bank account once; enter the other side as lines (credit
  the customer who paid, debit the supplier or expense you paid). The cash/bank
  line is added on posting. *Against bills* sets a party line against that
  party's open bills (old "Against Ref"); what is not set against a bill stays
  on account as an advance (old "On A/c"). Cash cannot go below zero. A future
  date is allowed only for a post-dated cheque (bank voucher, PDC ticked).
  Posted vouchers are locked; cancelling (with a reason) reverses the entry and
  reopens the bills, unless the advance was already adjusted.
- **Payment allocation (S7061).** Set a party's advances and credit notes
  against their bills without moving money; *Undo* reverses an adjustment.
- **Bank reconciliation.** Enter the date the bank cleared each entry; the
  summary shows book balance, uncleared items and the bank's balance.
- **Ledger statement, day book (S8015), trial balance (S7036), profit & loss
  (S7016), balance sheet (S7015).** Built from posted entries. Opening and
  closing stock are not in the books yet, so profit is income minus expenses
  booked. Opening balances are entered in the ledger master and must balance.
- **Tally XML** (old S9049 "Post Voucher in Tally") on the day book: ledger
  entries for the period, for Tally's Import Data. Ledger names must match
  the ledgers in Tally.

Not ported: GST advance receipt voucher (S7057, not needed for goods), voucher
approval (S7034/S7050), cost centres and budgets, interest calculation, cash
and fund flow.

### Production and quality (BOM → work order → production → QC)

- **Masters.** Machines (S1034), operators (S1020), shifts, rejection and
  breakdown reasons (S1019), and settings (S9036) naming the QC hold,
  finished goods, rejection and rework stores.
- **BOM (S1017).** One BOM per item per process (the location, e.g. the
  anodizing line), with revisions. Lines give quantity per piece, waste %,
  the store each material is taken from, and *customer's* for job work parts.
  Only an approved BOM can be used; changing one means a new revision.
- **Work orders (S4001).** In-house or job work, with lot number, shift and
  machine per line. An item can only be planned where it has an approved BOM.
  Approve, send back, or close the unmade balance with a reason. The order
  shows the material needed and what has been used so far.
- **Production entry (S4004).** Pick open work-order lines, enter made,
  rejected and hours, with rejection reasons (must add up to the rejected
  quantity) and breakdown hours. Posting takes the materials from stock by
  the BOM, puts good parts in the QC hold store (or straight into the store
  for items that need no QC) and rejected parts in the rejection store.
  Cancelling reverses it, unless the lot was already inspected.
- **Inspection (S1511) and check sheets (S1041).** Items marked *needs
  inspection* wait here after production. Enter readings against the item's
  approved check sheet (measured values are checked against the limits),
  then accepted, rejected and on-hold quantities. Held parts (S1503) are
  decided later: OK to the store, rejected, or sent to rework.
- **Reports.** Production register (S4005), plan vs actual (S4015) and
  rejection analysis (S1526, by reason, item, machine or operator).

Not ported: automatic planning from schedules (S4009), material requirement
and shortage (S4010/S4011), rework segregation (S1513/S1525), rejection
transfer (S1534), breakdown register (S4021), pre-despatch inspection
(S1528), gauge calibration, barcode label printing.

Type an old menu code (e.g. `S5052`) in the menu search box to jump to a screen.

### E-invoice and e-way bill (Sandbox.co.in)

- `EINVOICE_PROVIDER=mock` gives fake IRNs and e-way bill numbers for
  practice; `sandbox` calls Sandbox.co.in (Quicko GSP). Keys live only in
  `.env` (`SANDBOX_API_KEY`, `SANDBOX_API_SECRET`); tokens are cached on the
  server and never logged.
- `python manage.py sandbox_check` tests the key login (one API call);
  `--taxpayer` also tests the company's e-invoice portal API user.
- On a posted invoice with an IRN: **Make e-way bill** (distance, vehicle or
  transporter, LR), **Change vehicle** (Part B, e.g. after a breakdown) and
  **Cancel e-way bill** (within 24 hours). Cancelling the invoice cancels the
  e-way bill and then the IRN. Needs the *manage e-way bills* right.
- **E-way bills without an IRN** (Sales → E-way bills). For job work invoices
  (all lines are job work charges, so the portal refuses the IRN route),
  delivery challans and goods sent for job work. On a posted job work invoice
  press **Make e-way bill**: the customer's parts come from the annexure (their
  challan value), the taxes are the invoice's, and the total is parts + invoice
  total. When the item's code is a service SAC, the HSN used on its last e-way
  bill is filled in. Checks before sending: HSN of goods, totals add up,
  vehicle or transporter. Change vehicle and cancel work as above; cancelling
  the invoice cancels its e-way bill.

### How billing works

1. Save an invoice as a **draft**. GST is worked out by the server as you type:
   CGST+SGST within the state, IGST across states or for SEZ, no tax for
   exports/SEZ under LUT. Rates come from the HSN master for the invoice date.
2. **Post** it. In one transaction the system allocates the invoice number,
   checks stock and the credit limit, issues stock, books the sales voucher,
   creates the receivable, and queues the e-invoice. Posted invoices cannot be
   edited; they can only be cancelled (with a reason), which reverses
   everything and keeps the number.
3. The **worker** requests the IRN (and the e-way bill when distance and
   vehicle are given), stores the IRN, acknowledgement and signed QR, then
   emails the PDF to the customer.

### Automation compared with the old system

| Was manual                                 | Now                                   |
|--------------------------------------------|---------------------------------------|
| Click per invoice for IRN and e-way bill   | Queued on posting, generated by the worker, retried with backoff |
| Print, then email or WhatsApp by hand      | PDF emailed automatically once the IRN exists |
| GSTR-1 via Excel templates                 | GSTR-1 JSON for the portal from posted documents |
| Rates looked up by hand                    | Customer rate list fills rate, discount and part code |
| Jobs only ran with the main screen open    | Worker container runs continuously    |

## Not done yet

- **Going live on e-invoice.** The Sandbox.co.in provider is built
  (`backend/apps/gst/sandbox.py`); the live app still runs on `mock`. To switch,
  set `EINVOICE_PROVIDER=sandbox`, `SANDBOX_BASE_URL=https://api.sandbox.co.in`
  and the company's e-invoice portal API user (`SANDBOX_IRP_USERNAME` /
  `SANDBOX_IRP_PASSWORD`), after ASP onboarding with Quicko.
- **WhatsApp delivery**, stores,
  payroll-type modules and the other ~1,100 old screens.
- **GSTR-1 sections** CDNUR (notes to unregistered buyers), advances, nil-rated
  and document summary.
- **Data migration** from the old SQL Server databases.
- **Invoice layout** per customer; the PDF has the fields the old High Tech
  layout printed, in one standard design.

## Development without Docker

```bash
cd backend
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
DJANGO_DEBUG=1 .venv/bin/python manage.py migrate
DJANGO_DEBUG=1 .venv/bin/python manage.py seed_demo
DJANGO_DEBUG=1 .venv/bin/python manage.py runserver      # http://localhost:8000
DJANGO_DEBUG=1 .venv/bin/python manage.py test tests     # backend tests

cd ../frontend
npm install
npm run dev                                              # http://localhost:5173, proxies /api to :8000
```

## Layout

```
backend/
  config/            settings (all from environment variables), URLs
  apps/core/         companies, financial years, number series, audit log, login
  apps/masters/      units, HSN + dated rates, items, parties, rate list, locations
  apps/accounts/     chart of accounts, vouchers, receivables (open items)
  apps/inventory/    stock movements and stock summary
  apps/sales/        orders, invoices, notes; tax.py (GST maths), services.py (posting), pdf.py
  apps/gst/          e-invoice model, NIC payload, providers, GSTR-1, worker command
  tests/             GST maths and end-to-end billing tests
frontend/src/
  api/               fetch client and API types
  components/        shell, lookups, generic master screen, line grid
  screens/           invoice, note and order editors, masters, reports, admin
```

## Job work registers and stock documents (Gate & stores)

| Code | Screen | What it shows |
|---|---|---|
| S3016 | Job work register | Every customer challan, the invoices that sent its parts back, and the balance |
| S3017 | Stock register (job work) | Customer and part wise opening, received, rejected, despatched and closing for a period |
| S3018 | Daily stock register | Day by day opening, receipts, issues and closing of each item in each store |
| S3019 | Non-returnable issue | Material that leaves stock without a sale (scrap, samples, plant use). Draft → Post → Cancel |
| S3020 | Item merging | Moves stock from one item code to another; can switch the old code off |

Posting needs the `post_…` permission and cancelling the `cancel_…` permission (Stores in-charge has both).

## Buying: indents, incoming inspection, purchase returns (Purchase)

- **Indents** (`/purchase/indents`, S2001): a department asks for material. Purchase head approves it. **Pending indents**
  (S2002) lists what is still to order; tick lines, pick a supplier and a draft purchase order is made (rate from the last
  order). An order can't be approved for more than the indent asked. The indent closes itself when fully ordered, reopens if
  that order is cancelled, and can be closed by hand. Roles: stores and production raise indents; purchase head approves.
- **Incoming inspection** (`/purchase/incoming-inspection`, S3004): items marked *needs inspection* go to the QC hold store when
  the MRN is authorised. Quality enters accepted / rejected quantity (part now, rest later); accepted moves to the receiving
  store, rejected to the rejection store with a reason. A receipt can't be cancelled while inspections stand.
- **Purchase returns** (`/purchase/returns`, S7049): material sent back. Not billed yet: stock goes out and that quantity
  drops off "pending MRN for bill pass". Already billed: pick the bill; posting also makes a debit note (Dr supplier,
  Cr input GST, Cr purchase) and a negative payable, capped at what the bill holds. A bill can't be cancelled while a return
  against it stands.
- **Supplier payments** were already there: Accounts > Bank voucher, paying the supplier with bill-wise allocation.

## New financial year, credit note limits, lost e-way bill replies

- **Next financial year** (Admin > Financial years, S9020): "Start 2027-28" makes the year and copies every number
  series. A prefix with the year in it (BJ/26-27/) becomes BJ/27-28/ and starts at 1; one without (PK-) keeps
  counting. Only one year ahead can be set up; pressing again only fills in what is missing. A document dated in the
  new year that still points at last year's series is numbered from the new year's twin automatically, and the
  number-series list shows the newest year first. Do it any time in March.
- **Credit notes**: never more than the invoice's value; for rejection / short supply also never more quantity per item
  than the invoice had (counting earlier notes), and the invoice must be named. A rejection credit note on a job work
  invoice puts the parts back on the customer's challans (newest challan first); it can't be cancelled once those parts
  are billed again.
- **E-way bill reply lost**: if generating fails (timeout, or the portal says it already exists: 604 / 4002), the app
  asks the portal for the e-way bill of that document or IRN (`find_bill`, `find_ewb_by_irn`) and saves it instead of
  failing or making a second one.

## Users, roles and passwords; login page

- **Users & roles** (Administration > Users & roles, S9002; also from the user menu): add a person with roles
  (groups) and companies and a temporary password; switch people off when they leave (never deleted, so the audit
  trail keeps their name; switching off ends their sessions); reset a password to a temporary one. Needs the
  `auth.*_user` permissions: the super administrator or the new **Administrator** role. An office administrator can't
  touch a super administrator, can't switch themselves off or change their own roles, and only grants companies they
  work in. API: `/api/users/`, `/api/users/{id}/reset-password/`, `/api/users/roles/`.
- **Temporary passwords** must be changed at the next sign-in: until then the API refuses everything except
  `/api/auth/me/`, `/api/auth/change-password/` and logout. Anyone can change their own password from the user
  menu; other sessions are signed out. Django's password rules apply (length, common, numeric, similar to name).
- **Login page** (`screens/auth/Login.tsx`, `LoginShell`): a framed teal panel with a live plating-plant
  illustration (`screens/auth/PlantScene.tsx`: hoist carries a rack through degrease > rinse > zinc > passivate
  and the parts change colour, bubbles, smoke, gears, workers), the sign-in card on the right and a help note in
  the curved corner. Around the frame (large screens) `screens/auth/Backdrop.tsx` draws a faint blueprint dot
  grid, slowly turning gears, nuts, a bolt and rising bubbles. Teal + amber colours; styles are the `login-*` / `pl-*` rules in `index.css`. Clock and a
  light/dark switch in the header. No company data is shown before sign-in; motion stops for reduced-motion
  users; on phones the scene sits above the card. The forced "choose your own password" screen uses the same
  frame. Caps Lock warning, show/hide password.
- After sign-in the user lands on the **app launcher** (`/apps`, `screens/launcher/Launcher.tsx`): one tile per
  app on the same backdrop as the login page. Only **ERP** is live; HR, Email, Office, D-Meet and Computer Vision
  are listed greyed as "Coming soon" (to switch one on later, set `live: true` and give it a route in `APPS`).
  The ⓘ button / name / `I` key opens a side panel with what the app does and first tasks. Inside the ERP, the
  grid button next to the company name (top of the sidebar) goes back to the launcher. Styles: `lx-*` in `index.css`.
- `/admin/users` is an app screen: it is listed in `frontend/nginx.conf` and `vite.config.ts` next to the other
  app screens under `/admin/`, so it is not sent to Django admin.

## Security settings for a server

Set these in `.env` when the app goes on a server:

- `SECURE_HTTPS=1` once the site has an HTTPS certificate (secure cookies, HSTS).
- `AUTH_TOKEN_HOURS` (default 12): how long a sign-in lasts.
- `LOGIN_RATE` / `LOGIN_USER_RATE` (default `20/min`, `8/min`): limits on password attempts.
- Keep `SEED_DEMO=0`. `seed_demo` refuses to run without `SEED_DEMO=1` or `--force`, because it adds demo data and resets role permissions.
- Restrict `/admin/` (Django admin) to your office IP or a VPN in the outer web server.

## Organisations: one app for several clients

Each client is an organisation with its own address (`<slug>.varintel.ai`). Every business table carries its
organisation, and Postgres row-level security keeps organisations apart even if a query in the app is wrong
(`backend/apps/core/tenancy.py`, `rls.py`, `routing.py`). An organisation may also live in a database of its own.

**Platform console** (`platform/`, compose service `platform`): Varintel's own admin portal, a separate React app
and server. From it a platform admin makes organisations (shared or own database), renames them, adds their domains,
switches them off and on, sets plan limits and subscription dates, keeps their e-invoice portal logins, moves them
between the shared database and their own, removes a move's old copy, and sees everything done. It answers only at a
`PLATFORM_HOSTS` address (e.g. `console.varintel.ai`, pointed at the server's `PLATFORM_PORT`, default 8081) and only to
users named in `PLATFORM_ADMINS`; every client address refuses it. The management commands below still work.

**Bringing a server that ran before organisations up to date** (rehearsed on a copy of High Tech's data):

1. On the server, in the app folder (live: `~/hitech-host`), look first; this changes nothing:
   `python3 scripts/saas_live_settings.py`. It lists the settings below, the database login the app uses and the
   app users who are superusers. A superuser is the top login of its own organisation only; to work in every
   organisation (Varintel's platform admins) it must also be named in `PLATFORM_ADMINS`.
2. Add the settings: `python3 scripts/saas_live_settings.py --write` (backs up `.env`, adds only what is missing,
   makes the secrets on the server and never prints them): `POSTGRES_APP_USER`, `POSTGRES_APP_PASSWORD`,
   `FIELD_ENCRYPTION_KEY` (never change it afterwards), `DEFAULT_ORG_SLUG=hitech`, `DEFAULT_ORG_NAME=Hi-Tech`.
3. Back up the database just before the deploy:
   `docker compose exec -T db pg_dump -U <POSTGRES_USER> -Fc <POSTGRES_DB> > ~/erp-before-organisations.dump`.
   Going back means this backup **and** the previous commit: the old code cannot write to the upgraded tables.
4. Deploy as usual. At start-up the backend upgrades the database as the owner, makes the first organisation from
   `DEFAULT_ORG_*` (every row already there becomes its), creates the app login and then runs as that login.
5. Check: `python3 scripts/saas_live_settings.py` shows the organisation and the app connected as `erp_app`;
   sign in and open a bill.

**Running several organisations:** `manage.py create_organisation` (a new client, optionally `--own-database`),
`move_organisation --to own|shared` (keeps every id; holds the organisation's work during the copy, its users see
"being moved" for that time; removes the old rows only if they are exactly as copied),
`set_portal_login` (an organisation's e-invoice portal login per GSTIN, encrypted), `migrate_all` (every
database). Run them as the owner: `docker compose exec -e ERP_DB_OWNER=1 backend python manage.py ...`.

**Limit, for now: Varintel's platform admins can't sign in inside an organisation that has its own database.**
Their logins live in the shared database, and an own-database organisation's sign-ins are looked up in its own
database, so they are refused there (refused, never let in elsewhere). Look after such an organisation with the
commands above, or with a login made for it inside that organisation. Shared-database organisations are not
affected.

## Data-safety rules, purchase return print / e-way bill, production plan

- Deleting a company, e-invoice or a document's ledger voucher is refused while records point at it (PROTECT).
- HSN rates used by posted sales/purchase documents are frozen; new rates must start after the last posted date.
- A party's ledger moves between Sundry Debtors and Sundry Creditors when its type changes (unless moved by hand).
- Autopack bills are job-work bills when the customer sent those parts on a challan; manual invoices cannot use
  stock that is packed for other packing lists. GST unit codes must be from the official UQC list.
- IRN and e-way bill cancels recover a lost portal reply by asking the portal (`irn_status`: ACT / CNL).
- Purchase return: `GET /api/purchase/returns/{id}/pdf/` (debit note when against a bill, else return challan);
  e-way bill pre-filled from `GET /api/gst/eway-bills/prefill/?purchase_return=` (outward, sub type Others
  "Purchase return", doc type challan; editable). A return with an active e-way bill cannot be cancelled.
- Production plan S4009 (`/api/production/plan/?year=&month=&upto=`): schedule minus despatched, finished-store
  stock and open work orders = to make; BOM explosion (semi-finished components exploded for their shortfall)
  against free stock (not QC hold / rejection / rework) and open POs. `POST /api/production/plan/work-orders/`
  makes draft work orders, one per process (job work per customer). Material shortage S4010: `/api/production/shortage/`.
