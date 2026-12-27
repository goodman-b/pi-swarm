# Swarm

Leaderless, self-organizing multi-agent swarms for Pi and Pi Roam: parallel peers on a shared board with an independent harvest verifier.

A swarm run (`goodmanb.piswarm.run`) mirrors a run's goal, status, phase, peers, board path and summary plus a live board snapshot (events, active claims, completed slices, peer states, cache-hit percentage and report tail). The **Board** view shows completion progress, compact metrics, collapsible claim/completed-slice chips, a scrollable two-column peers column grouped by state (with a peer inspector, `lanes/<peer>.md` viewer and peer posts), and a kind-badged live feed with thread chips, search, claim-chatter toggle, explicit Follow and a pinned Steer bar. The **Report** and **Overview** views show `REPORT.md` and the run record.

Peers are launched by the classic Pi CLI extension's `swarm_start` and managed from the CLI; this plugin is the live Pi Roam mirror and control surface. In Pi Roam, agents can `list` recent runs under the board root, `read` a run record, `board` its shared snapshot, `report` its `REPORT.md`, `update` the record, `cancel` a non-terminal run, and `steer` a peer (appending a structured event to `board.jsonl`). Board reads never write a board file; `steer` is the only write, confined strictly to the run's directory.
