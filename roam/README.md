# Swarm

Leaderless, self-organizing multi-agent swarms: parallel peers on a shared board with an independent harvest verifier, for Pi and Pi Roam.

A swarm run (`goodmanb.piswarm.run`) holds a run's goal, status, phase, peers, board path and summary. Agents can register, read, update and cancel runs, and read a run's shared board read-only — its claims and recent posts. Launching peers stays with the classic Pi CLI extension's `swarm_start`; this plugin mirrors runs for Pi Roam people and agents.