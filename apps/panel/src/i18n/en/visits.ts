import type ptBR from "../pt-BR/visits";

const visits: typeof ptBR = {
  title: "Visits", lead: "Booked visits, attendance and enrollment reported by the school, and the follow-up that would be done.",
  disclaimer: "Test mode with fictitious data: no message, call or email leaves from here. The queue below shows what would be sent, when and why.",
  noAccess: "Only an owner, admin, manager or attendant uses visits.",
  offTitle: "Module off for this company", offHint: "Turn it on to record visits and see the simulated queue. Only an owner or admin turns it on.",
  enable: "Turn visits on (test mode)", disable: "Turn visits off",
  settingsTitle: "Reminder", reminderHours: "Send the reminder how many hours before the visit", save: "Save",
  newTitle: "Record a booked visit", newHint: "Name of the adult guardian and phone. Nothing about the student. If the phone has an open funnel opportunity, the visit links to it.",
  guardianName: "Guardian", phone: "Phone", startsAt: "Date and time", appointmentRef: "Calendar ID (optional)", create: "Record",
  listTitle: "Visits", empty: "No visit recorded.", funnelLinked: "linked to the funnel",
  report: "Report", reschedule: "New time", rescheduleButton: "Reschedule",
  statuses: { scheduled: "Booked", confirmed: "Confirmed by the guardian", attended: "Attended", no_show: "Did not attend", enrolled: "Enrolled", declined: "Declined", negotiating: "Negotiation with the team", human_task: "Task for the team", closed: "Closed", canceled: "Canceled" },
  queueTitle: "Simulated queue", queueHint: "Nothing here is sent. When the time comes, the item becomes \"would be sent\".", queueEmpty: "Nothing in the queue.",
  when: "When", kind: "What", reason: "Why", state: "Status", text: "Text that would be sent",
  kinds: { confirmation: "Visit confirmation", reminder: "Reminder", no_show_invite: "Invitation to a new time", post_visit_objection: "Post-visit question", human_task: "Task for the team" },
  reasons: { scheduled: "Visit booked", rescheduled: "Visit rescheduled", reminder_window: "Hours before the visit, as configured", no_show: "No-show confirmed by the school", attended: "Attended and has not enrolled yet", negotiating: "Asked to negotiate: continues with a person", human_task: "Needs a person" },
  states: { pending: "Waiting for the time", simulated: "Would be sent (simulated)", blocked: "Blocked: asked not to be contacted", canceled: "Canceled: the visit changed before" },
  messages: {
    confirmation: "Hello, {name}. Your visit to the school is booked for {date}. Can you confirm you will come? If needed, we can pick another time.",
    reminder: "Hello, {name}. A reminder of your visit to the school on {date}. Can we count on you? If needed, we can pick another time.",
    no_show_invite: "Hello, {name}. We missed you at the visit on {date}. Would you like to pick a new time?",
    post_visit_objection: "Hello, {name}. Thank you for the visit. Is there any question or anything keeping you from enrolling? We can help with the next step.",
    human_task: "Internal, not sent to the guardian: someone on the team needs to take this visit.",
  },
  errors: {
    module_disabled: "The module is off for this company.", invalid_transition: "That status is not valid from the current one.",
    visit_not_started: "Attendance and enrollment only after the visit time.", starts_in_the_past: "The new time has already passed.",
    idempotency_conflict: "This request key was already used for another request.", guardian_required: "Enter the guardian and the phone.",
    opportunity_not_found: "Opportunity not found.", opportunity_phone_mismatch: "The phone is not the opportunity's.", not_found: "Visit not found.",
  },
};
export default visits;
