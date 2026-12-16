# Commands and tools

The terminal runs `wb <command>`; Ask calls the tool of the same job. Both give the same answer text.

| Job | Terminal | Ask tool | Moves the screen |
|---|---|---|---|
| What is on screen | `wb where` | `workbench_where` | no |
| The table for the question | `wb answer` | `workbench_answer` | no |
| Fields and their definitions | `wb fields` | `workbench_fields` | no |
| A field's values, counted | `wb values <field>` | `workbench_values` | no |
| Sites live data can read | `wb sites` | `workbench_sites` | no |
| Pick a site | `wb site <name>` | `workbench_site` | yes |
| Group by one or two fields | `wb group <field> [field]` | `workbench_group` | yes |
| Keep, add or leave out a value | `wb only` / `wb also` / `wb exclude <field> <value>` | `workbench_filter` | yes |
| Remove filters | `wb unfilter [field]` | `workbench_unfilter` | yes |
| Chart a measure | `wb measure <name>` | `workbench_measure` | yes |
| Dates | `wb range 7d` (any whole number of days) | `workbench_range` | yes |
| Compare with the period before | `wb compare on` | `workbench_compare` | yes |
| Back to the start | `wb reset` | `workbench_reset` | yes |
| The people behind the number | `wb users` | `workbench_users` | no |
| One person, visit by visit | `wb user <id>` | `workbench_user` | no |
| A funnel | `wb funnel <step> <step> …` | `workbench_funnel` | no |
| Pages with the most clicks | `wb pages --site=<name>` | `workbench_pages` | no |
| What was clicked on a page | `wb heat <path> --site=<name>` | `workbench_heat` | no |
| How far a page was scrolled | `wb scroll <path> --site=<name>` | `workbench_scroll` | no |
| Rage and dead clicks per page | `wb friction --site=<name>` | `workbench_friction` | no |
| Where outbound clicks went | `wb outbound [path] --site=<name>` | `workbench_outbound` | no |
| People with a recorded visit | `wb recordings --site=<name>` | `workbench_recordings` | no |
| Previews of a change | `wb preview retag / bot / internal / event / page …` | `preview_retag`, `preview_mark`, `preview_event_meaning`, `preview_page_type` | no |
| The notebook | `wb notes`, `wb save "<title>" "note"` | `workbench_notes`, `workbench_save` | no |
| Skills | `wb skills`, `wb skill <name> [file]` | `workbench_skills`, `workbench_skill_read` | no |

`--device=desktop` or `--device=mobile` (phones and tablets) narrows the page commands; Ask passes `device`.
Ask cannot type notes, mark their status or delete them: those stay with the owner and the terminal
(`wb note`, `wb add`, `wb status`, `wb delete`).
