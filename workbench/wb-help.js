// The words of wb help: what every command does. Kept apart so wb.mjs holds only what the commands do.
import { MEASURES } from './defs.js';
import { RANGES } from './state.js';

export const help = () => `wb moves the workbench window and prints what is behind it.
The unit is the user: visits and events are rolled up to one row per user for the dates on screen.

There are two sources. Every answer says which one it came from:
  sample   invented users and events. Safe to show anywhere.
  live     the real production database, read-only, one site at a time. These are real
           visitors: keep user ids and rows inside this terminal, and say "live" when
           you report a number. wb cannot change the database.

  wb connect [name]             tell the window a terminal is connected (shown in its bar)
  wb disconnect                 end that
  wb source <sample|live>       switch the source (starts a clean question)
  wb sites                      the sites that live data can read
  wb site <name>                read live data for this site
  wb where                      the question on screen, its totals, and the number open on it
  wb log [--json] [--all]       the trail: the terminal's commands and the owner's clicks, newest first
  wb answer [--json] [--all] [--no-revenue]  the table for the question on screen (--no-revenue: a lighter read)
  wb users [--json] [--offset=N] the users behind the number open on screen (or the question), latest first, 50 at a time
  wb user <id> [--json]         what one user did, event by event (ids come from wb users)
  wb group <field> [field]      group by one or two fields     (wb group none)
  wb only <field> <value>       keep only users with this value
  wb also <field> <value>       keep users with this value too (Mobile or Tablet)
  wb exclude <field> <value>    leave those users out
  wb unfilter [field]           remove the filters on a field, or all of them
  wb measure <name>             chart this measure: ${MEASURES.map((m) => m.key).join(', ')}
  wb sort <measure|group|change> [asc]  order the table, high to low unless asc, e.g. wb sort rate
  wb range <${RANGES.map(([k]) => k).join('|')}|Nd>  the date range (any whole number of days, e.g. 45d)
  wb fix <YYYY-MM-DD|off>       end the days on a fixed day (the screen's link is then sealed), or let them roll
  wb compare <on|off>           compare with the period before
  wb show "<question>"          set the whole question, e.g. wb show "g=first_channel&m=rate" (the range stays unless named)
  wb reset                      back to the starting question for this source
  wb fields                     the fields this source can group and filter by, with definitions
  wb values <field>             the values of a field among the users on screen, counted without that field's own filter
  wb events [--site=<name>]     the site's event names in the dates on screen, busiest first: what event:<name> steps can be

The notebook (shared with the window; kept in the database once its login exists):
  wb notes [--json]             saved analyses and notes, newest first
  wb report "<project>"         one Notebook project as a client report: totals only, dated and sourced
  wb save "<title>" ["note"]    save the question on screen with a note; the notebook records its dates and totals
  wb note "<title>" "note"      write a note that is not tied to a question
  wb add <id> "text"            add a line to a note (ids come from wb notes; the first 8 characters do)
  wb status <id> <open|done|acted> ["next step"]   mark progress
  wb funnel <step> <step> …     a funnel on the question on screen, e.g. wb funnel page:/ event:add_to_cart event:purchase
                                (page:/path, page:/prefix/* or event:name; 2 to 8 steps; event names: wb events)
  wb delete <id>                delete a note for good (asks nothing: say which one)

Skills (playbooks for jobs, the same for every site):
  wb skills                     the skills, each with when to use it
  wb skill <name> [file]        one skill in full, or one of its reference files

What people did on a page (live data; the dates on screen; --site=<name> names the site, as every read should;
--device=desktop|mobile, mobile = phones and tablets):
  wb pages                      the pages with the most clicks, to pick from
  wb heat <path>                the elements clicked on one page: name, selector, clicks, rage, dead, visits
  wb scroll <path>              how far visits scrolled that page (the last days of the range: 14 at most, fewer on a
                                busy page, and it says how many;
                                a first read of a page can take longer than a repeat)
  wb friction                   rage and dead clicks per page
  wb outbound [path]            where outbound clicks went, by destination site (never the link itself)
  wb recordings [--site=<name>] the users with a recorded visit, newest first (with a filter: among the users on
                                screen), each with a link to the app's player
  wb funnel … --people          (live) also lists, per step, the newest 20 who dropped there and which have a recording
  wb token                      print the link that lets this machine's browser open the live terminal

Write PREVIEWS (live data, the site and days on screen). Nothing is written: applying comes in the app.
  Match visits with any of --channel= --referrer= --source= --campaign= --landing=/path or /prefix/* --country= --device=
  wb preview retag <match> --to=paid_social     visits that match would get this entry channel (one of the 12)
  wb preview bot <match>                        visits that match would be marked as bots
  wb preview internal <match>                   visits that match would be marked as internal
  wb preview event --event=<key> --as=<conversion|not>   past visits with the event start or stop counting as converted (28 days at most)
  wb preview page --path=</x or /x/*> --type=<type>     pages would get this page type (28 days at most)

Every command that changes the question moves the window last used at once and prints the new totals, and the
top rows when the question is grouped. A rate marked * rests on fewer than 20 conversions: a hint, not a finding.
Measure, compare and group keep the users sheet open; a change of who is counted closes it.
Live answers take a few seconds. Fields and values can be typed in any case, and a field by its start.`;
