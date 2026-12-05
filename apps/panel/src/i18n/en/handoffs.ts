import type { HandoffsDictionary } from "../pt-BR/handoffs";

const handoffs: HandoffsDictionary = {
  title: "Human handoff",
  lead: "Text conversations the agent passed to a person. While a conversation is here, waiting or being attended, nothing automatic goes out to that phone: no agent reply, no campaign. When you return it, automation resumes.",
  views: { open: "Open", mine: "Mine", closed: "Returned" },
  empty: { open: "No conversation is waiting for a person.", mine: "You are not attending any conversation.", closed: "No conversation returned yet." },
  emptyBody: "When the text agent cannot answer, the conversation shows up here with the reason and a summary.",
  status: { waiting: "Waiting", attending: "Being attended", closed: "Returned" },
  requestedBy: { agent: "Asked by the agent", contact: "Asked by the contact", staff: "Asked by the team" },
  reason: "Reason",
  summary: "Summary",
  phone: "Phone",
  attendant: "Attended by",
  since: "In the queue since",
  assume: "Take the conversation",
  release: "Return to the agent",
  releaseNote: "Note when returning (optional)",
  releaseNoteHint: "One sentence for the team. Example: Enrollment agreed for Monday.",
  confirmRelease: "Return and resume automation",
  keepIt: "Back",
  automationOff: "Automation is suspended for this phone.",
  automationOn: "Automation resumed.",
  notYours: "This conversation is with another person. Only they or a manager can return it.",
  closedBy: "Returned by {name} on {when}",
  history: "History",
  event: { human_handoff_requested: "Entered the queue", human_handoff_assumed: "Taken", human_handoff_released: "Returned to the agent" },
  anonymous: "the system",
};

export default handoffs;
