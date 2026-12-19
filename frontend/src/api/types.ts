/** Shapes returned by the Django API. Money and quantities arrive as decimal strings. */

export type Decimal = string

export interface FinancialYear {
  id: number
  name: string
  start_date: string
  end_date: string
  is_closed: boolean
  locked_until: string | null
}

export interface Company {
  id: number
  code: string
  name: string
  legal_name: string
  gstin: string
  pan: string
  cin: string
  address1: string
  address2: string
  city: string
  state: number
  state_name: string
  pincode: string
  phone: string
  email: string
  bank_name: string
  bank_account_no: string
  bank_ifsc: string
  bank_branch: string
  invoice_terms: string
  invoice_tagline?: string
  einvoice_enabled: boolean
  allow_negative_stock: boolean
  /** Reason a new NRGP challan starts with: BIN, RWK, REJ, ASIS or OTH. */
  nrgp_default_reason?: string
  receipt_store?: string
  rejection_note_reopens_challans?: boolean
  round_off_invoice: boolean
  /** Job work receipts need the F57 no. typed in, digits only. */
  f57_mandatory: boolean
  /** An invoice may go above the balance on the customer order. */
  allow_over_order_invoice: boolean
  /** Every purchase receipt line must come from a purchase order. */
  purchase_receipt_needs_po: boolean
  /** Authorised signatory printed under the signature (CMC AU_NAME / AU_STAT). */
  signatory_name?: string
  signatory_designation?: string
  /** ISO form no. printed on purchase orders (CMC PO_FORM). */
  po_form_no?: string
  /** Person responsible for TDS and returns (CMC PER_*). */
  responsible_person?: { name?: string; designation?: string; pan?: string; address?: string; city?: string; state?: string; pin?: string }
  bank_micr?: string
  /** A purchase receipt needs a gate entry first (CMC GE_YN). */
  gate_entry_required?: boolean
  /** One purchase receipt may take lines from several purchase orders (CMC MULTI_PO). */
  multi_po_receipt?: boolean
  /** New items / customer orders wait for authorisation. */
  item_authorisation?: boolean
  order_authorisation?: boolean
  is_active: boolean
  financial_years: FinancialYear[]
  /** Whether e-invoices for this GSTIN can reach the portal: own / main login, missing, or not needed (test mode). */
  einvoice_login?: 'own' | 'main' | 'missing' | 'not_needed'
}

export interface User {
  id: number
  username: string
  first_name: string
  last_name: string
  email: string
  is_superuser: boolean
  permissions: string[]
  must_change_password?: boolean
}

/** The subscription (Varintel): a warning after valid_until, read-only after grace_until. */
export interface Licence {
  state: 'ok' | 'expired' | 'read_only'
  valid_until: string | null
  grace_until: string | null
}

export interface Session {
  token: string
  user: User
  companies: Company[]
  default_company: number | null
  licence?: Licence
}

export interface State {
  id: number
  code: string
  name: string
  short_name: string
}

export interface NumberSeries {
  id: number
  financial_year: number
  financial_year_name: string
  doc_type: 'SO' | 'SI' | 'CN' | 'DN' | 'GE' | 'JR' | 'PO' | 'MR' | 'PB' | 'PK' | 'CV' | 'BV' | 'JV' | 'WO' | 'PE'
  doc_type_display: string
  code: string
  name: string
  prefix: string
  next_number: number
  padding: number
  is_default: boolean
  is_active: boolean
  /** Only for documents under this GSTIN; empty = any. */
  gstin?: string
  no_back_date?: boolean
  /** When numbering restarts: Y = every financial year, M = every month, D = every day (legacy SERIES.YMD). */
  reset_period?: 'Y' | 'M' | 'D'
  reset_period_display?: string
  preview: string
  /** Fixed cash / bank (or sales) ledger of the series (legacy SERIES.BOOK_CODE). */
  book_ledger?: number | null
  book_ledger_name?: string
  /** S = single entry (book line added by itself), D = both sides typed (legacy SERIES.SD_YN). */
  entry_mode?: 'S' | 'D'
  default_location?: number | null
  default_rack?: number | null
  default_department?: number | null
  approver?: number | null
  approver_name?: string
}

export interface Uom {
  id: number
  code: string
  name: string
  gst_uqc: string
  decimals: number
}

export interface HsnRate {
  id?: number
  effective_from: string
  gst_rate: Decimal
  cess_rate: Decimal
}

export interface Hsn {
  id: number
  code: string
  description: string
  is_service: boolean
  rates: HsnRate[]
  current_rate: string | null
}

export interface Plant {
  id: number
  code: string
  name: string
  gstin: string
  legal_name: string
  address1: string
  address2: string
  city: string
  state: number | null
  state_name?: string
  pincode: string
  phone: string
  is_active: boolean
  /** The GSTIN bills from this plant go out under: its own, or the company's. */
  seller_gstin?: string
}

export interface Transporter {
  id: number
  code: string
  name: string
  /** GSTIN or TRANSIN, for the e-way bill. */
  transporter_id: string
  phone: string
  is_active: boolean
}

export interface Vehicle {
  id: number
  vehicle_no: string
  vehicle_type: 'R' | 'O'
  transporter: number | null
  transporter_name?: string
  transporter_gstin?: string
  driver_name: string
  driver_mobile: string
  is_active: boolean
}

export interface Location {
  id: number
  code: string
  name: string
  is_active: boolean
  plant?: number | null
  plant_code?: string
  /** The GSTIN bills sent from this store go out under. */
  seller_gstin?: string
  address1?: string
  city?: string
  state?: number | null
  pincode?: string
}

export interface EwayPlace { name: string; address: string; place: string; pincode: string; state: string }

/** Part A of the e-way bill as the portal will see it. */
export interface EwayRoute {
  supply: string
  document: string
  transaction_type: number
  transaction_label: string
  from: EwayPlace
  from_store: string
  dispatch_from_store: boolean
  to: EwayPlace
  inter_state: boolean
  goods_value: Decimal
  all_services: boolean
  /** Our plant the goods leave from when not the store's own address. */
  dispatch_plant?: number | null
  ship_to?: number | null
  /** Other addresses the goods may leave from / go to; why_not is set when that would change the bill's tax. */
  from_choices?: RouteChoice[]
  to_choices?: RouteChoice[]
}

export interface RouteChoice { id: number | null; label: string; why_not: string; place: EwayPlace }

export interface ItemGroup {
  id: number
  code: string
  name: string
  parent: number | null
  parent_code: string
  parent_name: string
  code_prefix: string
  prefix_digits: number
  prefix_name_letter: boolean
  needs_inspection: boolean
  is_stocked: boolean
  is_active: boolean
  item_count: number | null
  /** The next item code, for a group whose codes do not depend on the item's name. */
  next_code: string
}

export interface HsnCatalogEntry {
  id: number
  code: string
  description: string
  is_service: boolean
}

export interface Item {
  id: number
  code: string
  name: string
  item_type: string
  item_type_display: string
  group?: number | null
  group_code?: string
  group_name?: string
  uom: number
  uom_code: string
  hsn: number
  hsn_code: string
  drawing_no: string
  model_no?: string
  mrp?: string
  is_fixed_asset?: boolean
  remarks?: string
  goods_hsn?: string
  sale_rate: Decimal
  weight_kg: Decimal
  pack_qty: Decimal
  is_stocked: boolean
  reorder_level?: Decimal
  needs_inspection?: boolean
  plating_type?: string
  colour?: string
  /** Where a receipt of this item goes by default */
  store_location?: number | null
  store_location_code?: string
  store_rack?: number | null
  store_rack_code?: string
  /** Department that owns the item (CMC NITEM.D_CODE) */
  department?: number | null
  department_code?: string
  is_active: boolean
  /** Item authorisation (CMC S1061): P = waiting, A = approved. */
  approval_status?: 'P' | 'A'
  approved_at?: string | null
  /** With one shared item list (STK-04): the units (company ids) the item is ticked for. */
  units?: number[]
}

/** Settings of the whole organisation (Administration › Group Branding). */
export interface GroupSettings {
  /** Units share one item list, each item ticked for the units that use it (STK-04). */
  shared_item_list: boolean
  /** Every unit of the organisation; may_use = the signed-in user may tick or untick it. */
  units: { id: number; code: string; name: string; may_use: boolean }[]
}

/** An item code that means different items in different units: sharing the list waits until it is put right. */
export interface SharedItemConflict {
  code: string
  units: string[]
  fields: string[]
  names: string[]
}

export interface Department {
  id: number
  code: string
  name: string
  is_active: boolean
  /** Item authorisation (CMC S1061): P = waiting, A = approved. */
  approval_status?: 'P' | 'A'
  approved_at?: string | null
}

export interface PartyAddress {
  id?: number
  name: string
  gstin: string
  address1: string
  address2: string
  city: string
  state: number | null
  state_name?: string
  pincode: string
}

export interface Party {
  id: number
  code: string
  name: string
  party_type: 'C' | 'S' | 'B'
  party_type_display: string
  registration: 'REG' | 'COM' | 'URP' | 'SEZ' | 'OVS'
  registration_display: string
  gstin: string
  pan: string
  address1: string
  address2: string
  city: string
  state: number | null
  state_name: string
  state_code: string
  pincode: string
  contact_person: string
  phone: string
  email: string
  vendor_code: string
  credit_days: number
  credit_limit: Decimal
  is_active: boolean
  ledger: number | null
  addresses: PartyAddress[]
  district?: string
  cin?: string
  iec?: string
  /** Printed on purchase orders and bills instead of the name, when set. */
  print_name?: string
  contact3_name?: string
  contact3_phone?: string
  contact3_email?: string
  /** PIN code of another state than the party's (a warning). */
  pincode_warning?: string
  supplier_group?: number | null
  supplier_group_name?: string
  category?: number | null
  category_name?: string
  organisation_type?: '' | 'PUB' | 'PVT' | 'PART' | 'LLP' | 'PROP' | 'OTH'
  supplier_type?: '' | 'MFR' | 'TRD' | 'D1' | 'D2' | 'SRV' | 'CNS' | 'OTH'
  lead_days?: number
  fax?: string
  bank_micr?: string
  gst_registered_on?: string | null
  organisation_other?: string
  msme?: '' | 'MICRO' | 'SMALL' | 'MEDIUM'
  udyam_no?: string
  landline?: string
  website?: string
  contact_designation?: string
  contact2_name?: string
  contact2_designation?: string
  contact2_phone?: string
  contact2_email?: string
  factory_address1?: string
  factory_address2?: string
  factory_city?: string
  factory_state?: number | null
  factory_pincode?: string
  quality_certification?: string
  bank_account_name?: string
  bank_account_no?: string
  bank_name?: string
  bank_branch?: string
  bank_ifsc?: string
  approval_status?: 'P' | 'A' | 'R' | 'B'
  approval_status_display?: string
  registration_no?: string
  approved_items?: string
  yearly_audit?: boolean
  approval_remarks?: string
  approved_by_name?: string
  approved_at?: string | null
  documents?: PartyDocument[]
  tds_applicable?: boolean
  tds_section?: number | null
  tds_section_code?: string
  tds_rate?: Decimal | null
  tds_deductee?: '' | 'C' | 'N'
  /** The TDS rate a new bill of this supplier starts with ('' = no TDS) */
  tds_default_rate?: string
}

export interface PartyDocument {
  id: number
  kind: string
  kind_display: string
  original_name: string
  remarks: string
  uploaded_by_name: string
  created_at: string
}

export interface NamedRow {
  id: number
  name: string
  is_active: boolean
}

export interface IrnCheck { key: string; label: string; ok: boolean; detail: string; fix: 'bill' | 'transport' | 'customer' | 'company' | null; optional?: boolean }
export interface IrnInfo {
  needed: boolean
  reason: string
  /** Posted, needs an IRN, and none was asked for yet (e.g. e-invoicing switched on later). */
  can_start: boolean
  seller_gstin: string
  mode: 'practice' | 'test' | 'live'
  checks: IrnCheck[]
  ready: boolean
  cancel_until: string | null
}

export interface EInvoiceBrief {
  id: number
  status: 'PENDING' | 'GENERATED' | 'FAILED' | 'CANCELLED'
  irn: string
  ack_no: string
  ack_date: string | null
  ewb_no: string
  ewb_date?: string | null
  ewb_valid_until: string | null
  ewb_vehicle_no?: string
  ewb_cancelled_at?: string | null
  ewb_active?: boolean
  error: string
  attempts: number
}

export interface DocLine {
  id?: number
  /** Client-only row key for lines not saved yet; never sent to the server. */
  _k?: string
  line_no?: number
  item: number | null
  item_code?: string
  description: string
  customer_item_code?: string
  qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  order_line?: number | null
  /** Job work bill: the customer challans chosen for this line, knocked off before the oldest-first rest. */
  challan_picks?: { receipt_line: number; qty: string }[]
  /** On a debit / credit note: the bill line it corrects. */
  against_line?: number | null
  against_line_no?: number | null
  /** Pieces per box (CMC AVG_QTY); 0 = not set. */
  pack_qty?: Decimal
  /** Boxes on the line (CMC T_CASE). */
  packets?: number
  /** Box breakdown as typed; empty = worked out from qty and pieces per box. */
  box_breakdown?: string
  /** The breakdown printed on the bill (typed, else CMC's rule), from the server. */
  breakdown?: string
  hsn_code?: string
  uqc?: string
  discount_amount?: Decimal
  taxable_value?: Decimal
  gst_rate?: Decimal
  cgst_amount?: Decimal
  sgst_amount?: Decimal
  igst_amount?: Decimal
  cess_amount?: Decimal
  line_total?: Decimal
}

export type DocStatus = 'D' | 'P' | 'X'

interface TaxDocument {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  status: DocStatus
  status_display: string
  invoice_type: string
  invoice_type_display: string
  party: number
  party_name: string
  bill_name: string
  bill_gstin: string
  bill_address: string
  place_of_supply: number | null
  place_of_supply_name: string
  reverse_charge: boolean
  remarks: string
  taxable_value: Decimal
  cgst_amount: Decimal
  sgst_amount: Decimal
  igst_amount: Decimal
  cess_amount: Decimal
  round_off: Decimal
  grand_total: Decimal
  posted_at: string | null
  cancelled_at: string | null
  cancel_reason: string
  einvoice: EInvoiceBrief | null
  /** Whether this bill needs an IRN and why, and what the portal will check. */
  irn_info?: IrnInfo | null
  /** Whether goods worth over Rs 50,000 move with this bill (job work: parts + bill). */
  ewb_need?: { needed: boolean; goods_value: string; why: string } | null
  /** Live e-way bill numbers: the one made with the IRN and any made without it. */
  stage?: { ewb?: 'done' | 'waiting' | 'none'; irn: 'done' | 'waiting' | 'none' } | null
  ewb_numbers?: { no: string; id: number | null; date: string | null; valid_until: string | null; vehicle_no: string
    /** Value of goods on the e-way bill: for job work it includes the customer's parts. */
    value?: Decimal }[]
  /** Posted bills: whether it can be opened again to correct it (no IRN yet), and what that would cancel. */
  edit_info?: { allowed: boolean; why: string; ewbs: { no: string; until: string | null }[]; irn_queued: boolean } | null
  /** Posted bills: whether cancelling is allowed now, and what the portals will be asked to cancel with it. */
  cancel_info?: { allowed: boolean; why: string; until: string | null; also: { kind: string; no: string; until: string | null; url: string | null }[]
    /** Cancelled bills: the IRN and e-way bills that were cancelled with it. */
    cancelled?: { kind: string; no: string; at: string | null }[] } | null
  lines: DocLine[]
}

export interface SalesInvoice extends TaxDocument {
  ship_to: number | null
  location: number
  location_code: string
  order: number | null
  order_number: string
  customer_po_no: string
  customer_po_date: string | null
  freight_amount: Decimal
  freight_tax: Decimal
  tcs_rate: Decimal
  tcs_amount: Decimal
  transporter_name: string
  transporter_gstin: string
  transport_mode: string
  vehicle_no: string
  distance_km: number
  lr_no: string
  lr_date: string | null
  removal_at: string | null
  packages: number
  /** Packages typed by hand rather than added up from the lines' boxes. */
  packages_manual?: boolean
  packing_note?: string
  /** Documents through (CMC DOCU_T), carried from the last bill on a new one. */
  doc_through?: string
  /** Orders past their validity date (a warning; CMC bills anyway). */
  order_warnings?: string[]
  gross_weight_kg: Decimal
  due_date: string | null
  emailed_at: string | null
  job_work: boolean
  driver_name: string
  driver_mobile: string
  vehicle_type: 'R' | 'O'
  distance_auto: boolean
  eway_route: EwayRoute | null
  annexure: JobWorkAnnexureRow[]
  job_work_short: { line_no: number; item_code: string; missing_qty: Decimal }[]
  /** The place of supply the rules would choose; differs from place_of_supply when one was picked by hand. */
  place_of_supply_auto?: number | null
  /** An e-way bill made on the portal by hand (CMC ST38_NO): printed when the app made none. */
  manual_ewb_no?: string
  manual_ewb_date?: string | null
  /** Sale type as typed ('' = worked out), and the one the print shows (CMC S_TYPE). */
  sale_type?: '' | 'TAX' | 'JOB' | 'SERVICE'
  sale_type_shown?: 'TAX' | 'JOB' | 'SERVICE'
  /** Credit days as billed: due date minus bill date. */
  credit_days?: number | null
}

/** One challan line returned on a job work invoice ("Job work only" annexure). */
export interface JobWorkAnnexureRow {
  receipt_line: number
  receipt_number: string
  f57_no: string
  f57_date: string
  invoice_line_no: number
  /** Picked by hand with "Change challans" (not oldest first). */
  chosen: boolean
  item_code: string
  item_name: string
  uom: string
  received_qty: Decimal
  received_value: Decimal
  rejected_qty: Decimal
  previous_qty: Decimal
  qty: Decimal
  rate: Decimal
  value: Decimal
  balance_qty: Decimal
}

/** One item of a draft job work invoice, with the customer's open challans it can be sent back against. */
export interface JobWorkChallanOption {
  item: number
  item_code: string
  item_name: string
  uom: string
  qty: Decimal
  chosen: boolean
  challans: {
    receipt_line: number
    receipt_number: string
    f57_no: string
    f57_date: string
    received_qty: Decimal
    balance_qty: Decimal
    taken: Decimal
  }[]
}

export interface SalesNote extends TaxDocument {
  stage?: { irn: 'done' | 'waiting' | 'none' } | null
  note_type: 'CN' | 'DN'
  note_type_display: string
  against_invoice: number | null
  against_invoice_number: string
  reason: 'RATE' | 'REJ' | 'WRONG' | 'SHORT' | 'OTHER'
  reason_display: string
  /** GST return reason code (01 sales return ... 07 others); empty = the usual one for the reason. */
  gst_reason: '' | '01' | '02' | '03' | '04' | '05' | '06' | '07'
  gst_reason_display?: string
  /** The customer's own debit note this note answers (CMC DNCN_NO / DNCN_DT). */
  customer_ref_no: string
  customer_ref_date: string | null
  location: number | null
  /** How returned goods came back (CMC BILLMAS_DC VEH_NO, D_NAME, TRANSPORT, T_CASE, PACKING). */
  vehicle_no?: string
  driver_name?: string
  transporter_name?: string
  packages?: number
  packing_note?: string
  doc_through?: string
}

export interface OrderLine {
  id?: number
  line_no?: number
  item: number | null
  item_code?: string
  item_name?: string
  qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  delivery_date: string | null
  customer_po_line?: string
  pack_qty: Decimal
  remarks: string
  invoiced_qty?: Decimal
  /** Short-closed (CMC PORDER.E_YN): no longer billed or packed. */
  closed?: boolean
  closed_at?: string | null
  closed_by_name?: string
  close_reason?: string
}

export interface OrderRevisionChange {
  line: number | null
  item_code: string
  field: string
  old: string | null
  new: string | null
}

export interface OrderRevision {
  id: number
  revision_no: number
  revision_date: string
  reason: string
  changes: OrderRevisionChange[]
  changed_by_name: string
  changed_at: string
}

export interface CustomerOrder {
  id: number
  series: number
  number: string
  date: string
  party: number
  party_name: string
  ship_to: number | null
  customer_po_no: string
  is_job_work?: boolean
  customer_po_date: string | null
  status: 'O' | 'C' | 'X'
  status_display: string
  remarks: string
  /** Amendments (CMC REV_NO / REV_DT): 0 = never amended. */
  revision_no?: number
  revision_date?: string | null
  valid_from?: string | null
  valid_upto?: string | null
  /** Past its valid-until date today. */
  expired?: boolean
  revisions?: OrderRevision[]
  lines: OrderLine[]
  /** Authorisation (CMC S5018): P = waiting, A = authorised. */
  approval_status?: 'P' | 'A'
  authorised_at?: string | null
}

export interface PendingOrderLine {
  order_line: number
  order: number
  order_number: string
  order_date: string
  customer_po_no: string
  customer_po_date: string | null
  item: number
  item_code: string
  item_name: string
  ordered_qty: Decimal
  balance_qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  /** Open order (qty 0): no quantity limit, so balance_qty means nothing. */
  open_ended: boolean
  /** Pieces per box for the order line (else the item's standard pack). */
  pack_qty?: Decimal
  valid_upto?: string | null
  /** The order's validity has ended (billing still allowed, as in CMC). */
  expired?: boolean
  /** Set when the row is a purchase-order line (purchase gate entries), not a customer order line. */
  po_line?: number
}

export interface Preview {
  invoice_type: string
  place_of_supply: number
  supply_kind: 'INTRA' | 'INTER' | 'NIL'
  lines: (Required<Pick<DocLine, 'hsn_code' | 'uqc' | 'gst_rate' | 'discount_amount' | 'taxable_value' | 'cgst_amount' | 'sgst_amount' | 'igst_amount' | 'cess_amount' | 'line_total'>>)[]
  taxable_value: Decimal
  cgst_amount: Decimal
  sgst_amount: Decimal
  igst_amount: Decimal
  cess_amount: Decimal
  freight_amount: Decimal
  freight_tax: Decimal
  tcs_amount: Decimal
  round_off: Decimal
  grand_total: Decimal
}

export interface EInvoiceRow {
  id: number
  status: EInvoiceBrief['status']
  document_type: 'invoice' | 'note' | 'manual'
  document_id: number | null
  /** Typed in by hand on the New e-invoice page (no ERP document). */
  manual?: boolean
  /** The IRN was made on the IRP portal and entered here. */
  recorded?: boolean
  document_number: string
  document_date: string
  party_name: string
  amount: Decimal
  irn: string
  ack_no: string
  ack_date: string | null
  ewb_no: string
  ewb_valid_until: string | null
  ewb_cancelled_at?: string | null
  error: string
  attempts: number
  next_attempt_at: string
  created_at: string
  request_payload: unknown
  ewb_date?: string | null
  ewb_vehicle_no?: string
  cancelled_at?: string | null
  /** A stand-alone e-way bill for this invoice, made apart from the IRN. */
  other_ewb?: { id: number; no: string; valid_until: string | null; status: string; vehicle_no: string } | null
}

export interface AuditEntry {
  id: number
  created_at: string
  user_name: string
  action: string
  model: string
  object_id: string
  object_repr: string
  changes: Record<string, unknown>
  ip_address: string | null
  /** Documents only: the revision (full copy of header and lines) this action left. */
  revision: number | null
}

export interface FieldChange { field: string; old: unknown; new: unknown }
export interface LineChange { change: 'changed' | 'added' | 'removed'; line?: number; fields: FieldChange[] }
export interface DocumentRevision {
  revision: number
  /** First copy of a document made before history was kept */
  baseline: boolean
  doc_no: string
  doc_date: string | null
  action: string
  at: string | null
  user_name: string
  header: { field: string; value: unknown }[]
  lines: Record<string, Record<string, unknown>[]>
  header_changes?: FieldChange[]
  line_changes?: Record<string, LineChange[]>
}

export interface GateEntryLine {
  /** The item's own store and rack, for a receipt to start from (read only) */
  store_location?: number | null
  store_rack?: string
  id?: number
  line_no?: number
  item: number
  item_code?: string
  item_name?: string
  uom?: string
  order_line: number | null
  order_number?: string
  order_date?: string | null
  po_line?: number | null
  description?: string
  challan_qty: Decimal
  rate?: Decimal
  assessable_rate?: Decimal
  alt_qty?: Decimal
  alt_uom?: number | null
  remarks?: string
  received_qty?: Decimal
}

export type GateEntryType = 'PUR' | 'RET' | 'SRT' | 'JOB' | 'WAR' | 'CON' | 'WRT' | 'NRG'

export interface GateEntry {
  id: number
  series: number
  series_code: string
  number: string
  entry_at: string
  entry_type: GateEntryType
  entry_type_display: string
  party: number
  party_code: string
  party_name: string
  shipping_at: string
  bill_no: string
  bill_date: string | null
  challan_no: string
  challan_date: string | null
  invoice_value: Decimal
  delivery_mode: 'HAND' | 'TRANS' | 'COUR'
  transporter_name: string
  vehicle_no: string
  lr_no: string
  delivery_person: string
  contact_no: string
  eway_bill_no: string
  eway_bill_date: string | null
  no_eway_bill: boolean
  no_eway_bill_reason: string
  consignee: number | null
  lr_date: string | null
  driver_licence_no: string
  vehicle_insurance_no: string
  is_service: boolean
  original_invoice: number | null
  original_invoice_no: string
  original_invoice_date: string | null
  pdir_received: boolean
  packets: number
  package_type: string
  remarks: string
  status: 'O' | 'R' | 'X'
  status_display: string
  cancel_reason: string
  total_challan_qty: Decimal
  has_bill_copy: boolean
  has_legacy_bill_copy?: boolean
  receipt: { id: number; number: string; status: 'D' | 'A' | 'X' } | null
  lines: GateEntryLine[]
}

export interface ReceiptLine {
  id?: number
  line_no?: number
  gate_line: number
  item?: number
  item_code?: string
  item_name?: string
  uom?: string
  challan_qty?: Decimal
  received_qty: Decimal
  rejected_qty: Decimal
  rate: Decimal
  accepted_qty?: Decimal
  value?: Decimal
  /** N normal, R rework (legacy P_TYPE) */
  receive_type: 'N' | 'R'
  receive_type_display?: string
  /** Set by the server from the item: OK, or P awaiting inspection */
  inspection?: 'OK' | 'P'
  inspection_display?: string
  location: number | null
  location_code?: string
  rack: string
}

export interface Rack {
  id: number
  location: number
  location_code: string
  code: string
  name: string
  is_active: boolean
}

export interface JobWorkReceipt {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  gate_entry: number
  gate_entry_number: string
  gate_entry_at: string
  party: number
  party_code: string
  party_name: string
  challan_no: string
  challan_date: string | null
  f57_no: string
  f57_date: string | null
  rrgr_no: string
  rrgr_date: string | null
  road_permit_no: string
  total_cases: number
  rel_no: string
  transporter: string
  vehicle_no: string
  job_work: string
  /** N normal, C capital job work (legacy JW_TYPE); blank = not said */
  job_work_type: '' | 'N' | 'C'
  remarks: string
  status: 'D' | 'A' | 'X'
  status_display: string
  authorised_by_name: string
  authorised_at: string | null
  cancel_reason: string
  total_value: Decimal
  lines: ReceiptLine[]
}

export interface PendingChallanRow {
  receipt_id: number
  receipt_number: string
  receipt_date: string
  party: number
  party_code: string
  party_name: string
  item: number
  item_code: string
  item_name: string
  f57_no: string
  f57_date: string | null
  challan_no: string
  challan_date: string | null
  po_no: string
  received_qty: Decimal
  dispatched_qty: Decimal
  rejected_qty: Decimal
  balance_qty: Decimal
  age_days: number
}

/** Pending challans added up for one party and item (?group=item). */
export interface PendingChallanTotal {
  party: number
  party_code: string
  party_name: string
  item: number
  item_code: string
  item_name: string
  challans: number
  received_qty: Decimal
  dispatched_qty: Decimal
  rejected_qty: Decimal
  balance_qty: Decimal
  oldest_age_days: number
}

/* ------------------------------------------------------------------ purchase */

export interface TaxAmounts {
  hsn_code?: string
  uqc?: string
  gst_rate?: Decimal
  discount_amount?: Decimal
  taxable_value?: Decimal
  cgst_amount?: Decimal
  sgst_amount?: Decimal
  igst_amount?: Decimal
  cess_amount?: Decimal
  line_total?: Decimal
}

export interface PurchaseOrderLine extends TaxAmounts {
  id?: number
  line_no?: number
  item: number | null
  item_code?: string
  item_name?: string
  uom?: string
  description: string
  line_type: 'G' | 'F' | 'S'
  qty: Decimal
  conv_qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  delivery_days: number
  eta: string | null
  ship_date: string | null
  remarks: string
  received_qty?: Decimal
  indent_line?: number | null
  indent_number?: string
  /** Closed short on its own (legacy PODATA.E_YN); nothing more is received on it. */
  is_closed?: boolean
  closed_at?: string | null
  close_reason?: string
}

export type PoStatus = 'D' | 'A' | 'C' | 'X'

export interface PurchaseOrder {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  po_type: 'P' | 'J' | 'S'
  po_type_display: string
  party: number
  party_code: string
  party_name: string
  party_gstin: string
  revision_no: number
  revision_date: string | null
  quotation_ref: string
  quotation_date: string | null
  valid_from: string | null
  valid_upto: string | null
  shipping_at: string
  payment_terms: string
  /** Days of credit (legacy POMAS.CR_DAYS); new orders start with the supplier's. */
  credit_days?: number | null
  terms: string
  special_instructions: string
  remarks: string
  status: PoStatus
  status_display: string
  authorised_by_name: string
  authorised_at: string | null
  cancel_reason: string
  taxable_value: Decimal
  cgst_amount: Decimal
  sgst_amount: Decimal
  igst_amount: Decimal
  cess_amount: Decimal
  grand_total: Decimal
  total_qty: Decimal
  lines: PurchaseOrderLine[]
}

export interface PendingPoLine {
  po_line: number
  order: number
  order_number: string
  order_date: string
  party: number
  line_type: 'G' | 'F' | 'S'
  item: number
  item_code: string
  item_name: string
  uom: string
  ordered_qty: Decimal
  balance_qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  net_rate: Decimal
  eta: string | null
}

export interface MaterialReceiptLine {
  id?: number
  po_line: number | null
  po_number?: string
  po_date?: string | null
  po_qty?: Decimal | null
  /** 'F' = free of cost: valued at the assessable rate */
  po_line_type?: string
  /** Returnable receipt: the returnable issue line the goods come back against */
  returnable_issue_line?: number | null
  issue_number?: string
  issue_date?: string | null
  issue_qty?: Decimal | null
  item: number
  item_code?: string
  item_name?: string
  uom?: string
  challan_qty?: Decimal | null
  received_qty: Decimal
  rejected_qty: Decimal
  accepted_qty?: Decimal
  billed_qty?: Decimal
  rate: Decimal
  /** Value per unit of free-supply material (rate 0), for stock value */
  assessable_rate?: Decimal
  value?: Decimal
  location: number | null
  location_code?: string
  rack: string
  remarks: string
}

export interface MaterialReceipt {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  party: number
  party_code: string
  party_name: string
  /** N = normal purchase, R = goods back from a returnable issue */
  receipt_type: 'N' | 'R'
  receipt_type_display?: string
  gate_entry: number | null
  gate_entry_number: string
  challan_no: string
  challan_date: string | null
  bill_no: string
  bill_date: string | null
  eway_bill_no: string
  transporter: string
  vehicle_no: string
  remarks: string
  status: 'D' | 'A' | 'X'
  status_display: string
  authorised_by_name: string
  authorised_at: string | null
  cancel_reason: string
  total_value: Decimal
  lines: MaterialReceiptLine[]
}

export interface PendingMrnLine {
  mrn_line: number
  receipt: number
  receipt_number: string
  receipt_date: string
  party: number
  party_name: string
  supplier_bill_no: string
  supplier_bill_date: string | null
  item: number
  item_code: string
  item_name: string
  uom: string
  accepted_qty: Decimal
  balance_qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  net_rate: Decimal
  po_number: string
  po_date: string | null
  age_days: number
}

export interface PurchaseBillLine extends TaxAmounts {
  id?: number
  line_no?: number
  mrn_line: number | null
  mrn_number?: string
  mrn_date?: string | null
  po_number?: string
  po_date?: string | null
  item: number | null
  item_code?: string
  item_name?: string
  gstr2_ref?: string
  description: string
  qty: Decimal
  rate: Decimal
  discount_pct: Decimal
  /** Ledger debited (service / expense lines); null = the bill's purchase ledger */
  account?: number | null
  account_name?: string
  /** GST % typed on a service / expense line; null = the item's HSN rate */
  typed_gst_rate?: Decimal | null
}

export type PurchaseBillType = 'M' | 'S' | 'E'

export interface TdsSection {
  id: number
  code: string
  name: string
  rate_company: Decimal
  rate_other: Decimal
  threshold: Decimal
  ledger: number
  ledger_name: string
  is_active: boolean
}

export interface PurchaseBill {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  status: DocStatus
  status_display: string
  party: number
  party_code: string
  party_name: string
  party_gstin: string
  supply_kind: 'INTRA' | 'INTER' | 'NIL'
  bill_no: string
  bill_date: string
  rrgr_no: string
  rrgr_date: string | null
  transporter: string
  vehicle_no: string
  eway_bill_no: string
  itc_eligible: boolean
  bill_type?: PurchaseBillType
  bill_type_display?: string
  non_gst?: boolean
  purchase_account?: number | null
  purchase_account_name?: string
  tds_section?: number | null
  tds_section_code?: string
  packing_forwarding: Decimal
  freight: Decimal
  insurance: Decimal
  charges_tax: Decimal
  other_add: Decimal
  other_less: Decimal
  tcs_amount: Decimal
  round_off: Decimal
  tds_rate: Decimal
  tds_basic: Decimal
  tds_amount: Decimal
  net_payable: Decimal
  rate_difference_ok: boolean
  rate_differences: { line_no: number; item_code: string; bill_rate: Decimal; po_rate: Decimal }[]
  /** Billing more than was received on a receipt line, passed by someone with the right, with a reason */
  over_receipt_ok: boolean
  over_receipt_reason: string
  over_receipt: { line_no: number; item_code: string; receipt: string; balance: Decimal; billed: Decimal; excess: Decimal }[]
  due_date: string | null
  remarks: string
  taxable_value: Decimal
  cgst_amount: Decimal
  sgst_amount: Decimal
  igst_amount: Decimal
  cess_amount: Decimal
  grand_total: Decimal
  voucher_lines: { code: string; account: string; debit: Decimal; credit: Decimal }[]
  posted_at: string | null
  cancelled_at: string | null
  cancel_reason: string
  lines: PurchaseBillLine[]
}

export interface PurchaseCalc {
  supply_kind: 'INTRA' | 'INTER' | 'NIL'
  lines: (TaxAmounts & { rate: Decimal })[]
  taxable_value: Decimal
  cgst_amount: Decimal
  sgst_amount: Decimal
  igst_amount: Decimal
  cess_amount: Decimal
  order_total: Decimal
  grand_total: Decimal
  tds_basic: Decimal
  tds_amount: Decimal
  net_payable: Decimal
  charges_tax: Decimal
}

// ---------------------------------------------------------------- despatch

export interface ScheduleLine {
  id?: number
  line_no?: number
  item: number | null
  item_code?: string
  item_name?: string
  uom?: string
  days: Record<string, string>
  total?: Decimal
  tentative_1: Decimal
  tentative_2: Decimal
  remarks: string
}

export interface MonthlySchedule {
  id: number
  party: number
  party_code: string
  party_name: string
  year: number
  month: number
  schedule_date: string
  remarks: string
  total_qty: Decimal
  lines: ScheduleLine[]
  updated_at: string
}

export interface DiLine {
  id?: number
  line_no?: number
  item: number | null
  item_code?: string
  item_name?: string
  uom?: string
  di_no: string
  qty: Decimal
  tentative_qty: Decimal
  unload_time: string
  removal_at: string | null
  unload_location: string
  batch_no: string
  packed_qty?: Decimal
  invoiced_qty?: Decimal
}

export interface DeliveryInstruction {
  id: number
  party: number
  party_code: string
  party_name: string
  date: string
  remarks: string
  total_qty: Decimal
  di_numbers: string[]
  lines: DiLine[]
  updated_at: string
}

export interface PackingLineT {
  id?: number
  line_no?: number
  order_line: number
  order_number?: string
  order_date?: string
  item?: number
  item_code?: string
  item_name?: string
  uom?: string
  qty: Decimal
  pack_qty: Decimal
  packets?: number
  rate?: Decimal
  net_weight_kg?: Decimal
  di_line: number | null
  di_no?: string
  di_date?: string | null
  invoice?: number | null
  invoice_number?: string
  invoice_status?: string
  expired_at?: string | null
  remarks: string
  balance_qty?: Decimal | null
}

export interface PackingList {
  id: number
  series: number
  series_code: string
  number: string
  date: string
  party: number
  party_code: string
  party_name: string
  ship_to: number | null
  ship_to_name: string
  location: number
  location_code: string
  rack: string
  pack_type: string
  pack_type_display: string
  removal_at: string | null
  transporter_name: string
  vehicle_no: string
  tare_weight_kg: Decimal
  net_weight_kg: Decimal
  gross_weight_kg: Decimal
  remarks: string
  status: 'A' | 'X'
  status_display: string
  cancel_reason: string
  cancelled_at: string | null
  billing: 'N' | 'P' | 'B' | 'E'
  total_qty: Decimal
  total_packets: number
  total_value: Decimal
  lines: PackingLineT[]
  created_at: string
}

export interface PendingDi {
  di_line: number
  di_no: string
  di_date: string
  unload_time: string
  balance_qty: Decimal
}

export interface PackPendingLine {
  order_line: number
  order: number
  order_number: string
  order_date: string
  customer_po_no: string
  item: number
  item_code: string
  item_name: string
  customer_item_code: string
  uom: string
  ordered_qty: Decimal
  open_ended: boolean
  balance_qty: Decimal | null
  rate: Decimal
  discount_pct: Decimal
  pack_qty: Decimal
  weight_kg: Decimal
  delivery_date: string | null
  free_stock: Decimal | null
  di_lines: PendingDi[]
}

export interface BillableLine {
  id: number
  packing_list: number
  packing_number: string
  packing_date: string
  party: number
  party_name: string
  location: number
  location_code: string
  order_number: string
  di_no: string
  item: number
  item_code: string
  item_name: string
  uom: string
  qty: Decimal
  packets: number
  rate: Decimal
  discount_pct: Decimal
  value: Decimal
  age_days: number
}

// ---------------------------------------------------------------- accounts

export interface LedgerAccount {
  id: number
  code: string
  name: string
  group: number
  group_name: string
  system_key: string
  opening_balance: string
  is_active: boolean
  /** Kept bill by bill (legacy ACMAS.DREF_YN = 0): in outstanding / ageing, bills asked on vouchers. */
  billwise?: boolean
  depreciable?: boolean
  depreciation_rate?: string
}

export interface Book {
  id: number
  code: string
  name: string
  kind: 'C' | 'B'
  balance: string
}

export interface Allocation {
  id?: number
  open_item: number
  amount: string
  doc_type?: string
  doc_number?: string
  doc_date?: string
}

export interface AccountVoucherLine {
  id?: number
  line_no?: number
  account: number | null
  account_code?: string
  account_name?: string
  party?: number | null
  party_type?: string
  debit: string
  credit: string
  narration: string
  bill_side: '' | 'R' | 'P'
  allocations: Allocation[]
  on_account_amount?: string | null
  /** Paid / received for another unit of the group; null = this unit */
  for_company?: number | null
  for_company_code?: string
}

export interface AccountVoucher {
  id: number
  series: number
  series_code: string
  kind: 'C' | 'B' | 'J'
  kind_display: string
  number: string
  date: string
  book: number | null
  book_name: string
  mode: '' | 'CHQ' | 'NEFT' | 'UPI' | 'CASH' | 'OTH'
  cheque_no: string
  cheque_date: string | null
  utr_no: string
  is_pdc: boolean
  narration: string
  cleared_on: string | null
  status: 'D' | 'P' | 'X'
  status_display: string
  voucher_type: string
  amount: string
  book_amount: string | null
  gl_lines: { code: string; account: string; debit: string; credit: string }[]
  posted_at: string | null
  cancelled_at: string | null
  cancel_reason: string
  lines: AccountVoucherLine[]
  created_at: string
  mirror_of?: number | null
  mirror_of_number?: string
  mirror_of_unit?: string
  mirrors?: { id: number; unit: string; number: string; status: 'D' | 'P' | 'X' }[]
}

export interface OpenBill {
  id: number
  side: 'R' | 'P'
  doc_type: string
  doc_number: string
  doc_date: string
  due_date: string
  amount: string
  settled: string
  outstanding: string
}

export interface PartyBills {
  party: { id: number; name: string; party_type: 'C' | 'S' | 'B'; billwise?: boolean } | null
  bills: OpenBill[]
}

export interface AdjustmentT {
  id: number
  party: number
  party_name: string
  side: 'R' | 'P'
  date: string
  remarks: string
  is_cancelled: boolean
  amount: string
  lines: { open_item: number; doc_type: string; doc_number: string; doc_date: string; amount: string }[]
  created_at: string
}

export interface EwayBillLine {
  id?: number
  line_no?: number
  item: number | null
  product_name: string
  product_desc: string
  hsn_code: string
  qty: Decimal
  unit: string
  taxable_value: Decimal
  cgst_rate: Decimal
  sgst_rate: Decimal
  igst_rate: Decimal
  cess_rate: Decimal
}

/** Stand-alone e-way bill (no IRN): job work invoices, challans. */
export interface EwayBillDoc {
  id: number
  invoice: number | null
  invoice_number: string
  party: number | null
  party_code: string
  status: 'DRAFT' | 'GENERATED' | 'CANCELLED'
  status_display: string
  supply_type: 'O' | 'I'
  sub_supply_type: number
  sub_supply_type_display: string
  sub_supply_desc: string
  doc_type: string
  doc_type_display: string
  doc_no: string
  doc_date: string
  transaction_type: number
  from_gstin: string
  from_name: string
  from_address: string
  from_place: string
  from_pincode: string
  from_state: number
  to_gstin: string
  to_name: string
  to_address: string
  to_place: string
  to_pincode: string
  to_state: number
  ship_to_state: number | null
  total_value: Decimal
  cgst_value: Decimal
  sgst_value: Decimal
  igst_value: Decimal
  cess_value: Decimal
  other_value: Decimal
  total_inv_value: Decimal
  distance_km: number
  trans_mode: string
  vehicle_no: string
  vehicle_type: string
  transporter_id: string
  transporter_name: string
  trans_doc_no: string
  trans_doc_date: string | null
  ewb_no: string
  ewb_date: string | null
  valid_until: string | null
  cancelled_at: string | null
  cancel_reason: string
  error: string
  remarks: string
  created_at: string
  lines: EwayBillLine[]
}
