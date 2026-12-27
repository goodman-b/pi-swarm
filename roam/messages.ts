// The plugin's texts people read: its kind's and view's titles, its ticks' labels, its buttons.

import { swarmPlugin } from "./plugin.ts";

export const messages = swarmPlugin.messages({
	en: {
		kindTitle: "Swarm run",
		view: "Run",
		tickRead: "Read",
		tickWrite: "Manage",
		cancel: "Cancel run",
		peers: "Peers",
		board: "Board",
		goal: "Goal",
		summary: "Summary",
		updated: "Updated",
	},
	de: {
		kindTitle: "Swarm-Lauf",
		view: "Lauf",
		tickRead: "Lesen",
		tickWrite: "Verwalten",
		cancel: "Lauf abbrechen",
		peers: "Peers",
		board: "Board",
		goal: "Ziel",
		summary: "Zusammenfassung",
		updated: "Aktualisiert",
	},
});