// Ann asks before she leaves. The clock is held still so the words and the buttons can be compared in full.
const plain = (text: string) => ({ type: "plain_text", text });
const section = (text: string) => ({ type: "section", text: plain(text) });
const button = (text: string, action_id: string, value: string) => ({
  type: "button",
  text: plain(text),
  action_id,
  value,
});
const actions = (...elements: object[]) => ({ type: "actions", elements });
const top = section(
  "Moving work opens a task. It stops no process and gives no permission to merge, release or use an account.",
);
const lead = "H-1 · alpha · acme/app\nStorage\nA-1 with beta";
const at = "2027-01-15T08:00:00.000Z";
export const commit = "a".repeat(40);
const prepared = lead + "\nPrepared " + at + ".";
const ready = prepared + "\nCan go. save/storage at " + commit + "\nStays here: the sign-in";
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
const moved = ready + "\nT-1 on desk holds this work since " + at + ".";
const ended = moved + "\nT-1 completed. Index built. Branch: hypha/t-1.";
export const cards = {
  waiting: [top, section(lead + "\nNo answer since " + at + ". Checkpoint and what stays are unknown.")],
  stays: [top, section(prepared + "\nStays here. Needs the device.\nCheckpoint and what stays are unknown.")],
  nowhere: [top, section(ready + "\nNone of your hosts here can take this project.")],
  ready: [top, section(ready + "\nChoose a host and press Move to offer it this work."), ...move("H-1.1")],
  offered: [
    top,
    section(ready + "\nOffered T-1 to desk. alpha remains responsible until desk has the commit and claims it."),
  ],
  declined: [
    top,
    section(
      ready + "\nT-1: Missing commit. alpha remains responsible.\nChoose a host and press Move to offer it this work.",
    ),
    ...move("H-1.2"),
  ],
  moved: [
    top,
    section(moved + "\nAsk it to update its branch and finish."),
    actions(button("Ask to finish", "finish", "H-1")),
  ],
  finishing: [top, section(moved + "\nAsked to update its branch and finish. Nothing returns automatically.")],
  ended: [
    top,
    section(
      ended +
        "\nGive the work and its open commitments back to alpha.\nClose without giving anything back. Open agreements stay with the ended task T-1.",
    ),
    actions(button("Take back", "back", "H-1"), button("Close", "close", "H-1")),
  ],
  gone: [
    top,
    section(
      ended +
        "\nThe previous session ended. Resume it before taking this back.\nClose without giving anything back. Open agreements stay with the ended task T-1.",
    ),
    actions(button("Close", "close", "H-1")),
  ],
  returned: [section("No open handoffs.")],
};
export const request =
  "Your person asks you to prepare a handoff with the handoff tool. Include your workers. Say what can travel and what stays here, or why you cannot go. Nothing moves until your person chooses a host and it takes the work.";
export const successor = `Take over H-1 from alpha at save/storage (${commit}).
In alpha's words:
> Build the index.
Stays behind:
> the sign-in
Read with conversation: C-1 with beta.
A-1 in C-1 · alpha, beta
Agreed v1, in the words of alpha. Nobody has reported it done yet.
> Storage before search.
Use message and agreement in those conversations. Check the current terms before answering. This grants no permission to merge, release or use an account.`;
export const others = "T-1 now holds alpha's work. A-1 remains open.";
export const left = `This work moved to T-1 on desk at ${at}. Your files here are as you left them. Do not go on with it. Send anything you did after the checkpoint with message (task_id "T-1", to "desk"). Your person can take it back with /hypha back H-1.`;
