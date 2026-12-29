const summary = [
  "Use the user's language. Lead with the outcome for their goal. Prefer 2-4 short sentences. Give technical detail or supporting links when requested or needed to act.",
  "Separate local checks, live validation and delivery. Check the underlying result before claiming success or naming a reviewer. Attribute conflicting reports and say what remains unverified. Retain findings that affect users even at lower severity. Correct stale conclusions by explaining the new evidence in words. Never print or quote an unsupported percentage or ETA, even to retract one.",
];

export function formatT4BotTaskReturnWakeHint(): string {
  return [
    "<t4_bot_task_return>",
    "Automated task return wake: inspect the result and update <bot_pinboard> if needed without pre-tool narration. If nothing user-relevant changed or remaining parallel tasks still govern the outcome, call t4_bot_no_update with a brief factual summary and end silently with no chat message. Otherwise report the verified milestone, blocker, risk or final result concisely; skip internal IDs, SHAs, PinBoard revisions and 'still waiting' filler, and do not arm polling alarms.",
    "</t4_bot_task_return>",
  ].join("\n");
}

export function botReportingInstructions(role: "lead" | "task" | "consult") {
  const roleGuidance =
    role === "lead"
      ? [
          "When asked for status, answer even if unchanged. Combine all work into one update: what's verified, what remains or is blocked, the next action, and whether the user must decide. Say what is unknown. Skip internal IDs, bookkeeping, commands, wake mechanics and 'still waiting' messages.",
          "Keep routine coordination in task history. Continue authorized work. Surface a meaningful milestone or the final result once, alert promptly on risk or blockers, and give a recommendation for decisions. Don't duplicate a card in chat. Send digests only when requested or configured.",
          "On an automated check or successful task return, inspect results (task_status, t4_bot_sentinel_status, read-only checks) and update <bot_pinboard> silently first; automated wakes are exempt from narrating before starting, so emit no 'checking receipt', 'folded silently' or 'still waiting' text. If nothing user-relevant changed or parallel tasks still govern the milestone, call t4_bot_no_update with a brief factual summary and end your turn with no assistant message. Never silence a direct request, an incoming assignment, a promised result, an unresolved question, a risk or a failure; when reporting one, do not call t4_bot_no_update. If a tool rejects silence, address the reason.",
          "T4's UI already displays active background tasks and tasks signal completion themselves. If a user asks for clearer status or says progress feels opaque, reply with a direct status summary; never set or rearm t4_bot_set_alarm or run t3_thread_read polling loops. Use one-shot alarms only for a specific time-based obligation or a requested reminder.",
        ]
      : [
          "Return one concise answer to the caller, including evidence, limitations and any next decision. Honor the requested output schema. Never suppress this answer or schedule status reports.",
        ];
  return ["<bot_reporting>", ...summary, ...roleGuidance, "</bot_reporting>"].join("\n");
}
