export interface Machine { id: number; code: string; name: string; department: string; line: string; capacity_per_hour: string; is_active: boolean }
export interface Operator { id: number; code: string; name: string; department: string; is_active: boolean }
export interface Shift { id: number; code: string; name: string; start_time: string | null; end_time: string | null; is_active: boolean }
export interface Reason { id: number; code: string; name: string; kind: 'R' | 'B'; kind_display: string; is_active: boolean }
export interface QualitySettings { qc_hold_location: number | null; finished_location: number | null; rejection_location: number | null; rework_location: number | null; pdi_doc_ref?: string }

export interface BomLine {
  id?: number; line_no?: number; component: number | null; component_code?: string; component_name?: string; uom?: string
  qty: string; waste_pct: string; is_customer_supplied: boolean; issue_location: number | null; issue_location_code?: string
}
export interface Bom {
  id: number; item: number; item_code: string; item_name: string; uom: string; location: number; location_code: string; rev_no: number
  rev_date: string; cycle_time_sec: string; output_location: number | null; output_location_code: string; is_jobwork: boolean; remarks: string
  status: 'D' | 'A'; status_display: string; approved_at: string | null; lines: BomLine[]
}

export interface InspectionParameter {
  id?: number; line_no?: number; parameter: string; method: string; specification: string; instrument: string
  target: string | null; lsl: string | null; usl: string | null; sample_size: number
}
export interface CheckSheet {
  id: number; item: number; item_code: string; item_name: string; uom: string; rev_no: number; rev_date: string; remarks: string
  status: 'D' | 'A'; status_display: string; approved_at: string | null; parameters: InspectionParameter[]
}

export interface WorkOrderLine {
  id?: number; line_no?: number; item: number | null; item_code?: string; item_name?: string; uom?: string; bom?: number | null; bom_rev?: number
  plan_qty: string; machine: number | null; machine_code?: string; remarks: string; produced_qty?: string
}
export interface WorkOrder {
  id: number; series: number; number: string; date: string; wo_type: 'IN' | 'JW'; wo_type_display: string; party: number | null; party_name: string
  location: number; location_code: string; shift: number | null; shift_code: string; lot_no: string; remarks: string
  status: 'D' | 'A' | 'C'; status_display: string; approved_at: string | null; closed_at: string | null; close_reason: string
  plan_total: string; lines: WorkOrderLine[]; created_at: string
}
export interface Requirement { item: number; item_code: string; item_name: string; uom: string; customer_supplied: boolean; required: string; consumed: string }

export interface PendingWoLine {
  wo_line: number; work_order: number; wo_number: string; wo_date: string; wo_type: 'IN' | 'JW'; party_name: string; lot_no: string
  location: number; location_code: string; item: number; item_code: string; item_name: string; uom: string; bom: number; bom_rev: number
  machine: number | null; machine_code: string; plan_qty: string; balance_qty: string; output_location: number | null; cycle_time_sec: string
}

export interface ReasonQty { reason: number; reason_name?: string; kind?: 'R' | 'B'; qty: string }
export interface ProductionLine {
  id?: number; line_no?: number; wo_line: number; wo_number?: string; lot_no?: string; party_name?: string; item?: number; item_code?: string
  item_name?: string; uom?: string; prod_qty: string; rej_qty: string; ok_qty?: string; hours: string; operator: number | null; operator_name?: string
  machine: number | null; machine_code?: string; to_location: number | null; to_location_code?: string; needs_qc?: boolean; reasons: ReasonQty[]
  consumption?: { item: number; item_code: string; item_name: string; uom: string; qty: string; location_code: string; customer_supplied: boolean }[]
  qc?: { inspection: number | null; result: string; result_display: string } | null
  balance_qty?: string
}
export interface ProductionEntry {
  id: number; series: number; number: string; date: string; shift: number | null; shift_code: string; from_location: number; from_location_code: string
  remarks: string; status: 'D' | 'P' | 'X'; status_display: string; posted_at: string | null; cancelled_at: string | null; cancel_reason: string
  totals: { prod_qty: string; rej_qty: string; ok_qty: string }; lines: ProductionLine[]; created_at: string
}

export interface PendingQc {
  production_line: number; entry: number; entry_number: string; date: string; wo_number: string; lot_no: string; party_name: string
  item: number; item_code: string; item_name: string; uom: string; ok_qty: string; machine_code: string; operator_name: string; age_days: number
}
export interface Lot {
  production_line?: number; entry: number; entry_number: string; date: string; wo_number: string; lot_no: string; party_name: string
  item_code: string; item_name: string; uom: string; ok_qty: string; to_location_code: string; machine_code?: string; operator_name?: string
}
export interface Inspection {
  id: number; production_line: number; lot: Lot; plan: number | null; plan_rev: number | null; date: string; form_no: string
  /** PDI sheet header: the challan or invoice the parts go out against, and the finish. */
  challan_no: string; plating_type: string; colour: string
  accepted_qty: string; rejected_qty: string; hold_qty: string; reject_reason: number | null; reject_reason_name: string
  hold_reason: '' | 'DEV' | 'RWK' | 'SEG' | 'MTC'; hold_reason_display: string; result: 'OK' | 'NG' | 'HL'; result_display: string; remarks: string
  inspected_by_name: string; created_at: string; is_cancelled: boolean; decision_at: string | null; decision_by_name: string; decision_remarks: string
  dev_ok_qty: string; dev_reject_qty: string; dev_rework_qty: string
  readings: { parameter: number; name: string; specification: string; method: string; lsl: string | null; usl: string | null; values: string[]; observation: string; is_ok: boolean }[]
}

export const HOLD_REASONS = [
  { value: 'DEV', label: 'Deviation' }, { value: 'RWK', label: 'Rework' }, { value: 'SEG', label: 'Segregation' }, { value: 'MTC', label: 'Waiting for test certificate' },
]
