// The start of what Claude said, where a card shows only that: one flowing line, without the marks of its Markdown.

import { unmarked } from '../plugins/render/text.ts'
import { brief } from './card.ts'

/** A line that is only a mark: a rule, the line under a table's head, or the opening or end of a code block. */
const MARK_ALONE = /^\s*(?:[-*_|: ]{3,}|(?:`{3,}|~{3,}).*)$/

/** The marks a line begins with: quotes, and a list's point; the numbers of a numbered list stay. */
const LEADING = /^\s*(?:>\s*)*(?:[-*+]\s+)?/

/** The start of `text`, at most `length` characters, on one line and unmarked; empty when it has only marks. */
export function excerpt(text: string, length: number): string {
  // Of a long answer only the beginning is read.
  const lines = text
    .slice(0, length * 40)
    .split('\n')
    .filter((line) => !MARK_ALONE.test(line))
    .map((line) => cells(line.replace(LEADING, '')))
  return brief(unmarked(lines.join('\n')), length)
}

/** A table's row as its cells, spaces between them; any other line as it is. */
function cells(line: string): string {
  return /^\s*\|.*\|\s*$/.test(line) ? line.replaceAll('|', ' ') : line
}
