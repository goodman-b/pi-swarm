# Swarm

Board-coordinated multi-agent swarms in Pi Roam: parallel peers, a shared board, and an independent harvest verifier.

A swarm run (`goodman-b.pi-swarm.run`) holds a run's goal, status, phase, peers, board path and summary. Agents can register, read, update and cancel runs, and read a run's shared board read-only — its claims and recent posts. Launching peers stays with the classic Pi CLI extension's `swarm_start`; this plugin mirrors runs for Pi Roam people and agents.