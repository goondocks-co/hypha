// Ann asks before she leaves. The clock is held still so the words and the buttons can be compared in full.
const plain = (text: string) => ({ type: "plain_text", text, emoji: false });
const formatted = (text: string) => ({ type: "mrkdwn", text, verbatim: true });
const section = (text: string) => ({ type: "section", text: plain(text) });
const button = (text: string, action_id: string, value: string) => ({
  type: "button",
  text: plain(text),
  action_id,
  value,
});
const actions = (...elements: object[]) => ({ type: "actions", elements });
const top = section(
  "Move tells the host you choose to go on with the next steps, even if you had asked the session to wait. It stops nothing here and gives no permission to merge, release or use an account.",
);
const divider = { type: "divider" };
const at = "2027-01-15T08:00:00.000Z";
const date = "<!date^1800000000^{date_short_pretty} at {time}|2027-01-15 08:00 UTC>";
export const commit = "a".repeat(40);
const lead = (state: string, extra: string[]) => [
  divider,
  { type: "section", text: formatted("*alpha · " + state + "*") },
  {
    type: "rich_text",
    elements: [
      {
        type: "rich_text_section",
        elements: [
          "acme/app",
          "Storage",
          ...extra,
          "Open agreements: A-1 with beta",
          "Other projects: C-1 (acme/site)",
        ].flatMap((line, i) => {
          const label =
            /^(Next|Left behind|Why|Result \(completed\)|Branch|Question|Open agreements|Other projects):/.exec(
              line,
            )?.[0];
          return [
            ...(i ? [{ type: "text", text: "\n" }] : []),
            ...(label ? [{ type: "text", text: label, style: { bold: true } }] : []),
            { type: "text", text: line.slice(label?.length ?? 0) },
          ];
        }),
      },
    ],
  },
];
const next = "Next: Build the index and test it.";
const preparedLines = [next, "Left behind: the sign-in"];
const prepared = formatted("Prepared " + date);
const checkpoint = plain("H-1 · save/storage · aaaaaaa");
const ready = { type: "context", elements: [checkpoint, prepared] };
const moved = { type: "context", elements: [checkpoint, prepared, formatted("Moved to T-1 on desk " + date)] };
const move = (version: string) => [
  actions(
    {
      type: "static_select",
      action_id: "host-" + version,
      placeholder: plain("Choose a host"),
      options: [{ text: plain("desk"), value: "desk" }],
    },
    button("Move", "move", version),
  ),
  actions(button("Move all with a chosen host", "move-all", version)),
];
const finished = (note: string) => [
  ...lead("finished on desk", [
    "Result (completed): Index built.",
    "Branch: hypha/t-1 on the remote",
    note,
    "Close leaves the agreements open with T-1 and gives nothing back.",
    next,
  ]),
  moved,
];
const close = button("Close", "close", "H-1");
export const cards = {
  waiting: [
    ...lead("not answered yet", [
      "If the session is asleep, type anything there so the lead reads the request and answers.",
    ]),
    { type: "context", elements: [plain("H-1"), formatted("Asked " + date)] },
  ],
  stays: [
    ...lead("stays on this machine", ["Why: Needs the device."]),
    { type: "context", elements: [plain("H-1"), prepared] },
  ],
  nowhere: [...lead("no host available", ["None of your hosts here can take this project.", ...preparedLines]), ready],
  ready: [top, ...lead("ready to move", preparedLines), ready, ...move("H-1.1")],
  offered: [
    ...lead("offered to desk", [
      "alpha remains responsible until desk has the commit and claims T-1.",
      ...preparedLines,
    ]),
    ready,
  ],
  declined: [
    top,
    ...lead("ready to move", ["T-1: Missing commit. alpha remains responsible.", ...preparedLines]),
    ready,
    ...move("H-1.2"),
  ],
  moved: [...lead("at work on desk", preparedLines), moved, actions(button("Ask to finish", "finish", "H-1"))],
  question: [
    ...lead("waiting for your answer", ["Question: Which index should I rebuild?", ...preparedLines]),
    { type: "section", text: formatted("<https://app.slack.com/client/T0/D1/thread/D1-1.1|Answer in T-1’s thread>") },
    moved,
    actions(button("Ask to finish", "finish", "H-1")),
  ],
  finishing: [
    ...lead("at work on desk", [
      "Asked to update its branch and finish. Nothing returns automatically.",
      ...preparedLines,
    ]),
    moved,
  ],
  ended: [
    ...finished("Take back returns the work and open agreements to alpha."),
    actions(button("Take back", "back", "H-1"), close),
  ],
  gone: [...finished("The previous session ended. Resume it before taking this back."), actions(close)],
  returned: [divider, section("H-1 · Back with alpha. Branch: hypha/t-1 on the remote.")],
  closed: [divider, section("H-1 · Closed. Open agreements stay with T-1.")],
};
export const request =
  "Your own person (verified by Slack) typed /hypha away and asks for a checkpoint. Commit unfinished work on a branch of your own and push that branch, even if you were told earlier to leave the work uncommitted. Never push to main for this. If the project forbids pushing, follow that rule and say why you cannot go. Use the handoff tool to say what can go and what stays here, or why you cannot go. Include your workers. Nothing moves until your person chooses a host and it takes the work.";
export const successor = `Your person saw and approved the next steps quoted below. Do them now without asking again whether to begin. This settles any earlier instruction to wait for permission to start. All conditions of your agreements still apply. You have no new permission to merge, release or use an account.
Take over H-1 from alpha at save/storage (${commit}).
Your own branch starts at that commit, and your host pushes it. Commit there, also where the steps name another branch to commit or push to: that part of them is then done, and the work goes back from your branch.
Next steps in alpha's words:
> Build the index and test it.
Move approves only those steps. Here is the brief from alpha for background:
> Build the index.
> Stop here until authorized to implement.
Stays behind:
> the sign-in
Read with conversation: C-1 (acme/site) with beta.
A-1 in C-1 · alpha, beta
Agreed v1, in the words of alpha. Nobody has reported it done yet.
> Storage before search.
Use message and agreement in those conversations. Check the current terms before answering.`;
export const others = "T-1 now holds alpha's work. A-1 remains open.";
export const left = `This work moved to T-1 on desk at ${at}. Your files here are as you left them. Do not go on with it. Send anything you did after the checkpoint with message (task_id "T-1", to "desk"). If T-1 has ended by then, keep it and tell your person. Your person can take it back with /hypha back H-1.`;
