import type ptBR from "../pt-BR/funnel";
const funnel: typeof ptBR = {
  title: "Opportunity funnel", lead: "Track contacts and outcomes confirmed by your team.",
  from: "Created from", until: "Created until", source: "Source (exact)", campaign: "Campaign (exact)", unitFilter: "Unit (exact)", export: "Export CSV", contacts: "Unique contacts", enrolled: "Confirmed enrollments", losses: "Loss reasons",
  cohort: "Cohort by creation date. Current counts by stage; reached counts each opportunity once per stage. Conversion: reached this stage ÷ reached previous stage. Advanced-stage imports may lack prior history.",
  count: "Current", reached: "Reached", conversion: "Conversion", importTitle: "Import contacts", csv: "CSV content", preview: "Validate preview", confirm: "Confirm eligible rows", unit: "Unit", period: "Period / grade", format: "Download CSV template", importHint: "Up to 1,500 rows. Use template stage identifiers and ISO 8601 for ultimo_contato. Import adult contacts with a declared contact basis only. Enrollments require school confirmation. Importing sends no messages or calls.",
  line: "Row", status: "Validation", name: "Contact", stage: "Stage", reason: "Reason / justification", change: "Change stage", history: "History", reverse: "Reverse last change", imported: "Batch confirmed", empty: "No opportunities match these filters.",
  stages: { new: "New", contacted: "Contacted", qualified: "Qualified", scheduled: "Visit scheduled", visited: "Visit completed", negotiating: "Negotiating", enrolled: "Enrolled", no_response: "No response", no_show: "No-show", lost: "Lost", ineligible: "Ineligible", opt_out: "Opt-out" },
  statuses: { ready: "Eligible", invalid: "Invalid: check fields", duplicate_file: "Duplicate in file", duplicate_base: "Already in database", opt_out: "Opt-out: protection will be preserved", do_not_call: "Do-not-call list" },
};
export default funnel;
