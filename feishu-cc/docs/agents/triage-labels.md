# Triage labels

The skills speak of five triage roles. In this tracker a label is the value of a ticket's `Status:` line
(`issue-tracker.md`), and each role keeps its default string.

| Role in the skills | `Status:` value   | Meaning                                         |
| ------------------ | ----------------- | ----------------------------------------------- |
| `needs-triage`     | `needs-triage`    | The maintainer has not evaluated the ticket yet |
| `needs-info`       | `needs-info`      | Waiting on the reporter for more information    |
| `ready-for-agent`  | `ready-for-agent` | Fully specified, ready for an agent to build    |
| `ready-for-human`  | `ready-for-human` | Needs the user: their machine, account or phone |
| `wontfix`          | `wontfix`         | Will not be done; the ticket says why           |

When a skill names a role ("apply the AFK-ready triage label"), write the matching value on the `Status:` line.

A wayfinder map and its decision tickets carry a `Type:` line and no triage role: they are decisions to make, with no
work to hand out.
