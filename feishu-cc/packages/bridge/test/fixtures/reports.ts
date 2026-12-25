// What the report fixtures (report-plugins/) share with test/reports.test.ts: the report port each object of teller
// got, by the number of its setup, so that a test makes any of them report when it likes, an object replaced or stopped
// included, as a callback that object left behind would.

import type { PluginReport } from '../../src/host/contract.ts'

/** The report port of each object of teller, by the number of its setup; set by each setup. */
export const tellers = new Map<number, (detail: PluginReport) => void>()
