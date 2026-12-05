import type ptBR from "../pt-BR/leads";

const leads: typeof ptBR = {
  title: "Lead capture", lead: "School form and API intake, with source and campaign. The quick reply is simulated only: nothing is sent or dialed.",
  testMode: "Test mode — use fictitious data only.",
  noAccess: "Only an owner, admin or manager can see lead capture.",
  readOnly: "You can see leads; configuring and reprocessing is for an owner or admin.",
  settingsTitle: "Settings", enabled: "Lead capture on for this company", schoolName: "School name on the form",
  units: "Units (one per line)", grades: "Grades (one per line)", interests: "Interests (one per line)",
  noticeVersion: "Privacy notice version", noticeText: "Privacy notice text",
  priority: "Reply priority", priorities: { high: "High", normal: "Normal", low: "Low" },
  windowStart: "Reply window: start", windowEnd: "Reply window: end", save: "Save",
  formLink: "Form address", formLinkHint: "Add utm_source, utm_medium and utm_campaign to each campaign link.",
  capturesTitle: "Recent arrivals", capturesEmpty: "No leads yet.",
  when: "When", name: "Name", phone: "Phone", channel: "Channel", origin: "Source", campaign: "Campaign", result: "Result",
  channels: { form: "Form", api: "API" },
  outcomes: { new_contact: "New contact", existing_contact: "Existing contact", excluded: "Do not contact" },
  statuses: { pending: "Pending", processed: "Processed", failed: "Failed" },
  retry: "Reprocess", retryAll: "Reprocess all failures", failedCount: "{count} failed",
  responsesTitle: "Reply queue (simulated)", responsesHint: "Items that would be answered on the allowed channel. No message goes out and no call is made.",
  responsesEmpty: "Queue is empty.", due: "Reply by", done: "Mark as handled",
  errors: { module_disabled: "Lead capture is off.", notice_required: "Turning it on needs a privacy notice version and text.", already_processed: "This arrival was already processed.", not_found: "Record not found.", unknown_unit: "Unit not in the list", unknown_grade: "Grade not in the list", unknown_interest: "Interest not in the list", processing_error: "Processing error" },
  form: {
    title: "Tell me more", lead: "Leave your contact and the school team will get back to you.",
    adult: "Parent or guardian name (adult)", phone: "Phone with area code", email: "Email (optional)", interest: "Interest", unit: "Unit", grade: "Grade", choose: "Choose",
    consent: "I allow the school to contact me about enrollment, under the privacy notice (version {version}).",
    submit: "Send", sent: "Received. The school team will contact you.", unavailable: "This form is not available.",
    tooMany: "Too many submissions in a row. Try again in a few minutes.", outdated: "The privacy notice changed. Reload the page and authorize again.",
    honeypot: "Do not fill in this field",
  },
};
export default leads;
