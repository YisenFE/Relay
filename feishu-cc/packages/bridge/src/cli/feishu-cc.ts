#!/usr/bin/env -S node --conditions=dreamux-source
// The feishu-cc command's entry script (spec §3.5): it only wires dispatch() to this process. The first line gives node
// the dreamux-source condition, under which the kernel's package resolves to its sources (spec §3.4 "找到内核源码").
// Runs only as a process of its own; test/feishu-cc.test.ts and test/feishu-cc-pair.test.ts run it.

import { text } from 'node:stream/consumers'
import { writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { systemClock } from '../host/clock.ts'
import { homeDirs } from '../host/paths.ts'
import { dispatch } from './dispatch.ts'

process.exitCode = await dispatch(process.argv.slice(2), {
  dirs: homeDirs(homedir()),
  events: process,
  clock: systemClock,
  exit: process.exit.bind(process),
  print: console.log,
  writeSync,
  input: () => text(process.stdin),
})
