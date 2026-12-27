// The swarm plugin's web-contract: the Swarm Board side entry's token (a `SessionParts` sidePart,
// `goodmanb.piswarm.swarm-board`), opened from the "+" pane menu beside the Coding chat transcript.

import { plugin } from "@earendil-works/pi-roam/v1/web";

/** The maker of the plugin's names on the page. */
export const swarmWeb = plugin("goodmanb.piswarm");

/** The Swarm Board side entry: no route of its own (the panel picks its run itself). */
export const SwarmBoardPane = swarmWeb.sidePart<undefined>("swarm-board");