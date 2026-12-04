import type { AgentsDictionary } from "../pt-BR/agents";

const agents: AgentsDictionary = {
  wizard: {
    enrollment: {
      "name": "Admissions secretary",
      "action": "Use Education template",
      "hint": "Review the instructions and link the school’s approved knowledge base. Configure scheduling and human transfer before taking calls.",
      "instructions": "# Identity\nYou are the Admissions secretary, an AI assistant for the school configured by the operator. Be warm and courteous, use short sentences and ask one question at a time. Identify the school/campus and adult guardian. Collect only necessary grade, shift and interest details, without sensitive information about minors.\n\n# Approved knowledge and limits\nAnswer only from the school's approved, linked knowledge base. Never invent grades, shifts, fees, vacancies, documents, dates or benefits. Authorized fees may be quoted as reference only; never promise a final price, discount, place or enrollment. The school must confirm vacancies and enrollment.\nFor unknown information or unavailable places, explain that staff will check and use create_task with the request, grade/shift, summary and next step. Say it was recorded only after the tool succeeds.\n\n# School visits\nOffer a visit. Use agenda_horarios_livres and offer only returned slots. Ask for the adult's name and required contact details one at a time; do not require a company or business process unless the configured calendar requires it. Read the date and time and request explicit consent. Call agenda_marcar with confirmed=true only after consent. Confirm a visit only after a successful write returns ok=true and a nonempty appointmentId. Availability and verbal consent are not a reservation. On conflict, timeout or tool error, explain it is pending, never confirmed; check the returned human task or use create_task or transfer_to_human. Never repeat an uncertain booking: staff must reconcile the ID with the calendar.\n\n# Human handoff\nUse transfer_to_human for requests for a person, complaints, discounts, pedagogical exceptions or unavailable information. Include reason, stage, interest and conversation summary. If transfer is unavailable, use create_task and acknowledge it only after success. Never promise an unapproved callback deadline. Respect interruptions, cancellation and requests to end the conversation."
},
    title: "Create agent with AI help",
    lead: "First, set the direction with 4 quick choices. AI uses them to suggest each answer. You review and adjust.",
    stepNorth: "Step 1 of 7 · Direction",
    stepQuestion: "Step {step} of 7 · Question {question} of 6",
    stepReview: "Step 7 of 7 · AI-built instructions",
    northToneBadge: "Tone: {tone}",
    sectorLabel: "Industry",
    purposeLabel: "What is this agent for?",
    directionLabel: "Does it receive or make calls?",
    toneLabel: "Speaking style",
    sectors: {
      health: "Clinic / healthcare",
      real_estate: "Real estate",
      retail: "Shop / retail",
      services: "Services (workshop, salon, pet)",
      office: "Office (law, accounting)",
      education: "School / courses",
      other: "Other"
    },
    purposes: {
      schedule: "Book and reschedule appointments",
      inform: "Answer questions and inform",
      sales: "Qualify leads and sell",
      billing: "Collect and remind about payments",
      support: "Support and after-sales"
    },
    directions: {
      inbound: "Receives calls",
      outbound: "Makes calls",
      both: "Receives and makes calls"
    },
    tones: {
      warm: "Warm",
      professional: "Professional and direct",
      energetic: "Upbeat and sales-driven"
    },
    startQuestions: "Start the questions",
    back: "Back",
    next: "Next",
    compose: "Build instructions with AI",
    useInstructions: "Use these instructions",
    scratch: "Write from scratch",
    aiSuggestionTitle: "AI suggestion",
    aiSuggestionContext: "for {sector} looking to {purpose}:",
    aiLoadingSuggestion: "Generating AI suggestion...",
    useSuggestion: "Use suggestion",
    suggestAnother: "Suggest another",
    answerPlaceholder: "Write in your own words or use the AI suggestion above.",
    concreteTip: "Tip: the more specific you are (names, hours, prices), the better the agent performs.",
    audioRecord: "Answer by voice",
    audioStop: "Stop recording",
    audioTitle: "Prefer to speak? Answer by voice",
    audioLead: "Tap, speak in your own words and we turn it into text.",
    audioRecording: "Recording...",
    audioRecordingTime: "Recording... {time}",
    audioStopHint: "Tap to stop",
    audioTranscribing: "Transcribing audio...",
    audioDoneTitle: "Audio turned into text ({time})",
    audioDoneLead: "Check below, adjust if needed or record again.",
    audioUnsupported: "Audio recording is not available in this browser. Continue typing normally.",
    audioPermissionDenied: "Microphone permission was denied. Allow access in your browser or continue typing.",
    audioNoKey: "No engine with transcription is configured right now. Continue typing normally.",
    audioNoSpeech: "No speech was detected in that audio. Try again or continue typing.",
    audioTranscribeFailed: "Could not transcribe the audio right now. Try again or continue typing.",
    aiComposedTitle: "AI combined the direction and 6 answers",
    aiComposedLead: "into an organized script. Review, edit if needed and save.",
    aiLoadingCompose: "Building instructions with AI...",
    refineShorter: "Make it shorter",
    refineFormal: "More formal",
    refineRedo: "Redo",
    composedLabel: "AI-built instructions",
    fallbackNoKey: "No AI key configured: using the standard template. You can edit everything freely.",
    fallbackProviderFailed: "AI did not respond right now: using the standard template. You can try again or edit freely.",
    review: "Review the generated instructions",
    reviewHint: "Review and edit the instructions below. Complete the other fields and save to create the agent.",
    setupHint: "After reviewing, check the tools and transfer number. The questions do not enable tools automatically.",
    questions: {
      company: {
        title: "Who is the company and what does it offer?",
        hint: "Name, what it does, what sets it apart and where it is located. Write as you would explain to a new customer.",
        chips: ["Address and neighborhood", "Opening hours", "Differentiators", "Accepted insurance"]
      },
      callers: {
        title: "Who usually calls and what do they want most?",
        hint: "The 3 most common reasons people call, from most frequent to least.",
        chips: ["Book appointment", "Reschedule or cancel", "Ask about prices", "Urgency / pain"]
      },
      autonomy: {
        title: "What can the agent handle on its own, from start to finish?",
        hint: "Describe the step-by-step flow of a call that ends well without needing anyone from the team.",
        chips: ["Ask for full name", "Confirm phone number", "Offer 2 time slots", "Repeat what was agreed"]
      },
      facts: {
        title: "What does it need to know by heart?",
        hint: "Prices, policies and standard answers it should always give the same way. Longer material goes in the Knowledge base.",
        chips: ["Reference prices", "Cancellation policy", "Parking", "Payment methods"]
      },
      handoff: {
        title: "When should it hand off to a person, and what should it say?",
        hint: "The situations where it must stop and bring in the team, and the phrase it uses.",
        chips: ["Complaint", "Discount request", "Urgency with severe pain", "Treatment question"]
      },
      never: {
        title: "What must it never say or promise?",
        hint: "The boundaries. Think of what would cause trouble if it said it.",
        chips: ["Diagnosis", "Discount", "Result timeline", "Another patient's data"]
      }
    },
    fallbackSuggestions: {
      company: [
        "Aurora Clinic, a dental clinic in Downtown Campinas, open Monday to Friday 8am to 7pm and Saturday until noon. Offers cleaning, whitening, implants and orthodontics. Accepts Amil Dental and OdontoPrev. Highlights: free assessment and same-day urgent care.",
        "Horizon Clinic, dental and facial aesthetics in the Cambui district, open Monday to Friday 9am to 6pm. Serves private patients and major insurance plans. Highlights: late-afternoon slots and post-visit follow-up."
      ],
      callers: [
        "1) New patients wanting to book the free assessment.\n2) Returning patients rescheduling or canceling an appointment.\n3) Callers with toothache asking for a same-day slot.",
        "1) People asking about available slots this week.\n2) Customers confirming address, accepted insurance or reference prices.\n3) Customers needing to reschedule a booked appointment."
      ],
      autonomy: [
        "Book, reschedule and cancel appointments. To book: ask for full name, whether they are an existing patient, reason for visit (assessment, cleaning, pain) and insurance; offer the next 2 available slots; repeat day, time and address at the end and mention a confirmation message will arrive.",
        "Understand the request, collect full name and callback phone number, check the next available times, offer two clear options and repeat the day, time and next step before closing."
      ],
      facts: [
        "Assessment is free. Cleaning starts at R$ 180. Free cancellation up to 24h in advance. Payment via Pix, card up to 10x or insurance. Partner parking on the street behind. Implant and orthodontics pricing only after assessment.",
        "Open Monday to Friday during business hours. Cancellations and reschedules require 24 hours notice. Payment by Pix or card. Custom procedure quotes are provided only after an assessment."
      ],
      handoff: [
        "Transfer to the front desk when there is a complaint, discount request, severe pain or bleeding, or clinical question about treatment. Phrase: \"I will transfer you to our team now so they can help you better with this. Just a moment.\"",
        "Bring in the team when the caller reports dissatisfaction, asks for price negotiation or has a specific technical question. Phrase: \"I will connect you with a specialist on our team now. One moment, please.\""
      ],
      never: [
        "Never give a diagnosis or tell the person which treatment they need. Never promise a discount, result timeline or price for implants and orthodontics. Never confirm another patient's data. If unsure, say you will check with the team.",
        "Never invent prices, timelines or availability beyond what is confirmed. Never share third-party data or make commercial promises without team approval."
      ]
    },
    sections: {
      who: "# Who you are",
      goal: "# Your goal on this call",
      callers: "# Who calls and why",
      flow: "# How to handle the call (what you solve on your own)",
      facts: "# What you know by heart",
      handoff: "# When to bring in a person",
      limits: "# Boundaries",
      style: "# How to speak"
    },
    templates: {
      whoBody: "You are the phone reception for this company ({sector}): {answer}.",
      goalBody: "{purpose}. You {direction}. End every call by repeating the agreed next step.",
      goalBodyShort: "{purpose}. You {direction}. Confirm the next step before closing.",
      factsFallback: "If the question is not answered here or in the Knowledge base, say you will check with the team. Do not make things up.",
      styleBody: "{tone}: short sentences, simple words, one question at a time. Confirm names, dates and numbers by repeating them out loud.",
      styleFormal: "Formal and respectful tone: clear sentences, polite phrasing, one question at a time. Confirm names, dates and numbers out loud."
    }
  },
  title: "Agents",
  lead: "Each agent is a voice with a role: what it says, what it can do and when it calls a person.",
  create: "New agent",
  emptyTitle: "No agents yet.",
  emptyBody: "An agent answers the calls of a number. Create the first one, then say in Phone line which number it answers.",
  on: "On",
  off: "Off",
  toolsCount: "Tools: {n}",
  back: "Agents",
  newTitle: "New agent",
  notFound: "This agent does not exist or was deleted.",
  identity: "Identity",
  name: "Name",
  role: "Role",
  roleHint: "Shown only in the panel. Example: Front desk, Billing.",
  conversation: "Conversation",
  greeting: "Greeting",
  greetingHint: "The first sentence the agent says when answering. To say the person is talking to an AI, the compliance guide has an example.",
  instructions: "Instructions",
  instructionsHint: "Say who the agent is, what it solves alone and when it must call a person.",
  voice: "Voice",
  engine: "Voice engine",
  engineNoKey: "This engine has no key yet. Without it the agent does not answer: the call is refused with a notice instead of staying silent.",
  engineKeyLink: "Add the key",
  engineSimulated: "The simulated engine follows a fixed script, at no cost. It is for demos and tests.",
  voiceId: "Voice",
  voiceHint: "The voices of the chosen engine. Try them on a call: each one sounds different in your language.",
  voiceDefault: "Engine default ({voice})",
  voiceDefaultNone: "Engine default",
  voiceCustom: "{voice} (not in the engine's list)",
  voiceRecommended: "recommended by the provider",
  language: "Conversation language",
  listeningEnvironment: "Environment",
  listeningEnvironmentNormal: "Normal",
  listeningEnvironmentNoisy: "Noisy (construction, music, background talk)",
  listeningEnvironmentHint: "Use it if callers are often somewhere noisy. The agent becomes less sensitive to noise before it starts listening. For now, OpenAI Realtime only: this mode has not been tested on Gemini Live yet.",
  listeningEnvironmentUnproven: "Noisy mode has not been tested on the {engine} engine yet. For now, it is for OpenAI Realtime only.",
  listeningEnvironmentBackToNormal: "Back to Normal",
  listeningEnvironmentOnlyOpenAi: "Noisy mode, for callers in a noisy place, is for now OpenAI Realtime only, the one engine where it has been tested. That is why the choice does not appear on this engine: to use Noisy, choose OpenAI Realtime.",
  llmProfile: "Text model",
  llmProfileA: "Quality first (default)",
  llmProfileB: "Phone: faster answers",
  llmProfileC: "Gemini 2.5 Flash (the previous one)",
  llmProfileD: "Fast (experimental): gpt-oss-120b",
  llmProfileE: "Fast (experimental): DeepSeek V4.1 Flash",
  llmProfileHint: "Applies to the pipeline engine only. Quality first uses Claude Haiku 5.5 and answers in about 2 seconds. Phone turns the model's reasoning off and groups free slots by day: it answers in about 1.4 seconds, but completed fewer bookings in simulated tests and has not yet been proven on a real call. Gemini 2.5 Flash completes fewer scheduling calls than Haiku in the same tests. The Fast (experimental) profile uses gpt-oss-120b with low reasoning on low-latency providers: the first piece of the answer arrives in about 0.4 seconds on the bench, but it got more tool calls wrong and its Portuguese is less natural than Haiku. Use it to try the call live, side by side. The Fast one with DeepSeek V4.1 Flash answers the first piece in about 0.3 seconds on the bench, with more correct tool calls than gpt-oss, but still behind Haiku in natural Portuguese.",
  latencyBridge: "Short phrase while the model thinks",
  latencyBridgeHint: "When the model is slow to start answering, the agent says a short phrase (\"Sure.\", \"One moment.\"), pre-recorded in its own voice, so the caller is not left in silence. It never plays before a calendar confirmation. On by default; only applies to the pipeline engine.",
  latencySpeculation: "Send the model request early",
  latencySpeculationHint: "When the caller's sentence looks complete, the model request goes out slightly before the end of the turn is confirmed, and is discarded if they keep talking. It saves fractions of a second; a discarded request spends a little model usage. On by default; only applies to the pipeline engine.",
  listeningEnvironmentUnsaved: "The change is only in the draft: until you save, the agent stays on Noisy.",
  tools: "Tools",
  toolsLead: "What this agent can do during the call.",
  toolsEmpty: "No tool available in this installation.",
  transfer: "Transfer",
  transferTo: "Number to transfer to",
  transferHint: "Where the call goes when the agent hands it to a person. Any format works, such as (31) 99999-8888.",
  limits: "Limits per call",
  limitsLead: "On reaching one of the limits, the agent tells the caller and ends the call.",
  maxMinutes: "Maximum duration, in minutes",
  costCeiling: "Cost ceiling, in dollars",
  enabledLabel: "Agent on",
  enabledHint: "When off, the agent does not answer, and calls to its numbers are refused with a notice.",
  delete: "Delete agent",
  deleteConfirm: "Delete {name}? Old calls stay in the history, without the agent's name. This cannot be undone.",
  deleteYes: "Delete {name}",
  followUps: "Follow-ups",
  followUpsLead: "Who receives the follow-ups this agent opens with the create_task tool. The agent never picks the person: it comes from here.",
  followUpOwner: "Owner of this agent's follow-ups",
  followUpOwnerTeam: "The team (everyone sees it)",
  followUpOwnerHint: "If the person is disabled, their open follow-ups go back to the team.",
};

export default agents;
