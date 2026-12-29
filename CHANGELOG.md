# Changelog

## 1.5.3 (template 7.0-21)

Import the new template after updating the module.

Fixes in the download since 2026-12-29 (template 7.0-21, 7.0-20 before):

- Neighbors and links (module and CLI): a neighbor is no longer taken for a Zabbix host because of a loopback or
  link-local address it announces; of several hosts with one chassis ID, the one with its name or address is taken; IPv6
  addresses match however they are written. A link ends at the right port when the neighbor sends its ifIndex as the
  port ID, and at no port when several ports of the host fit.
- Neighbors: a neighbor whose name differs from that of a Zabbix host in the domain part ("sw01.osaka", "sw01.tokyo")
  is another device; "sw01" and "sw01.tokyo" are still "sw01.tokyo.example.com" when only one host fits. A device that
  announces another domain part than its name in Zabbix has is found by its chassis ID or management IP address. The
  serial number that Cisco NX-OS adds to its name in CDP ("sw01(FOC1234ABCD)") is ignored.
- Search: a device behind a link aggregation whose LLDP / CDP neighbor is on a member port only is no longer shown as
  connected to the aggregation between two switches (search, location history, unused ports).
- Host groups: a host group chosen on the page or given to the CLI (`-g`) takes its subgroups along ("Network" with
  "Network/Tokyo"), as in the filters of Zabbix.
- Port list: the column "Status" is sorted by the status it shows (an admin-down port was sorted as a port that is
  down).
- Map editor: a double-click on a device, area or note goes to its name field. The arrow keys move an area with the
  devices and notes in it. Undo in one view (physical, L3) no longer takes back a setting changed in the other one. A
  device bound to a host keeps a name you gave it that ends with a number ("Rack 12"). Long names in full-width letters
  stay inside their box. Changes made while another layout is loaded are asked for before they are lost.
- Map layouts: a new layout under a name that someone else used in the meantime is not written over theirs; you are
  asked first. The page no longer fails to load a layout with several hundred hosts chosen. A layout that is full of the
  places of devices that were once connected can be saved again. A Super admin keeps the settings of a device whose host
  was deleted.
- Page: Esc, Enter and the arrow keys that belong to an input method (Japanese, Chinese, Korean) no longer close the
  search results or a dialog. A date typed in the change history is used when it is complete, not at every digit. A text
  selected to be copied and the control in use stay over the automatic refresh. The error of an old request no longer
  covers newer data, and choosing other hosts clears the results of the search.
- Template: a change of the neighbors of a port with a long list of them (more than 255 characters) is recorded, also
  when it is at the end of the list. A port whose switch reports no PVID shows the one VLAN it sends untagged.
- Template, trigger "Link down": no longer raised by `no shutdown` on a port whose cable was taken out while it was shut
  down. The triggers of the ports take the change over within an hour after the import.
- CSV comparison (LinkLens Pro, the page and the CLI `diff`): several ports of a device with the same name are paired by
  ifIndex. The CLI skips empty lines and says when a file is no LinkLens CSV.
- CLI `netbox` (Pro): connections through patch panels are compared, and devices whose names differ only in the domain
  part ("sw1.tokyo", "sw1.osaka") are told apart.
- Zabbix map generation (LinkLens Pro): two scopes whose long names begin alike get a map each in the CLI too.
- `install.sh`: the container of the Zabbix web service (scheduled reports) is no longer taken for a frontend.
- `linklens_snmpdump.sh`: works at the first use of the Net-SNMP commands by a user.
- Docker demo: after `demo reset --all` the cables stay plugged in when the container is started again.

New:

- Vendor of a MAC address: the search shows the vendor of each address (column "Vendor"), from the IEEE listings of the
  assigned blocks (MA-L, MA-M, MA-S and the IABs, in `module/LinkLens/oui/oui.txt`); a random address that phones and
  PCs use for privacy shows "Locally administered". The tooltips of the map show it for the devices from the MAC
  address tables and the CSV of the CLI command `find` has the column too. To run the CLI on another server than the
  Zabbix frontend, copy `oui.txt` next to it (`sudo cp module/LinkLens/oui/oui.txt /opt/linklens/`).
- Map: a line whose two ends differ in speed or duplex (found by LLDP / CDP, both ends up) has "⚠ Duplex" (or
  Speed) in its label, framed in red, and the values of both ends in its tooltip. A device between them that does not
  send LLDP or auto-negotiation at one end only shows this way. The counts above the Map tab have the number of such
  lines. The tooltip of a line also has the MTU of both ends (template 7.0-19 reads ifMtu), without a warning: devices
  report 1500 to 10000 by default depending on the model.
- PoE power of a device: the power sources of POWER-ETHERNET-MIB (rated power, power drawn, status) are read with the
  port details. The front panel shows "PoE 703 / 740 W (95%)" next to the host name, in yellow from 90 % on or when a
  power source is not on, each power source in its tooltip; the tooltip of the device on the map has it too. The
  template has the items "PoE power used" and "PoE budget utilization" and the trigger "PoE budget above
  {$LINKLENS.POE.WARN}%" (macros `{$LINKLENS.POE.ENABLED}` = 1, `{$LINKLENS.POE.WARN}` = 90; it resolves 5 points
  below).
- Search box and tab Changes & inventory: the tab Find and the search boxes of the tabs are replaced by one search box at the
  top, for every tab. What is typed narrows the tab shown (the front panel, the port list, the devices of the map with
  how many match, the lists of the tab Changes & inventory), and the text stays over the tabs. While a text is typed,
  "Where is a device connected?" below the box (or Enter) shows the switch port the device is connected to, with its
  location history (LinkLens Pro), and a port link opens that port on the front panel; a tab where nothing matches the
  text offers the same. The host groups and hosts
  of the page are always shown in the bar below the tabs, before the search box: a choice applies at once, without
  the buttons "Apply" and "Reset" (a host group or host is removed with its "×"), and is kept for the next visit as
  before. The new tab "Changes & inventory" has the lists over the whole network as tabs above the list,
  which has the whole width, with a line at their right that says what the list shown has: the change history (LinkLens Pro: the cabling changes, the tab Change history before, and the
  new devices in one list, newest first: buttons for the kind with how many of each, the period today or the last 7,
  30 or 90 days or dates, randomized MACs included or not, narrowed by the search box; the CSV has the rows listed; check the changes you
  know, of both kinds, and click "Acknowledge", with a message if you like: a cabling change is acknowledged in Zabbix
  as Update problem of its event does, the time opens the event details); the
  unused ports (LinkLens Pro, the tab Unused ports before); the network devices not in Zabbix (moved from Find, listed when the view is shown,
  narrowed by the search box, read again with "Refresh" of the toolbar; for a user who may add hosts, one line above
  the list says what "Add to Zabbix" does and has the button at its right end). The page opens a tab stored by an earlier version (Find,
  Change history, Unused ports) where it is now.
- New devices (LinkLens Pro): the view Change history of the tab Changes & inventory and the CLI command `newmac` list the devices
  whose MAC address no switch had listed before, newest first, with the vendor, IP address, Zabbix host, switch and port. For 7 days after LinkLens
  first reads a switch, the devices already connected to it are learned. A device seen on several ports is on the one
  with the fewest addresses, and its port follows a device that moves; random addresses only on request. Acknowledge the devices you know, with a message (users whose role
  allows "Acknowledge problems"; the CLI with `--ack` and `--message`), export the list as CSV, or let cron exit with code 3 while a
  device is not acknowledged (`--exit-code`). The addresses seen are kept in the layout directory (`newmacs.php`):
  run `newmac` hourly on the frontend server, as root or the web server user (see `cli/linklens.cron.example`), so
  that devices connected for a short time are found too.
- Buttons with words: the front panel has "Collapse all" / "Expand all" (the connection lists) at the right of the
  legend instead of an icon alone; the kind of unused ports (LinkLens Pro) is labeled "Unused". The pencil button of
  a device says the layout used ("Layout of the model", "Layout of this host") in its tooltip, no longer next to it.

Removed:

- The path between two addresses (the panel of the search box, the CLI command `path`) and the routing tables it
  followed. The template no longer has the discovery rule "LinkLens: routing table" (items
  `linklens.routes[...]`) or the macro `{$LINKLENS.ROUTE.MAX}`, and its walk of the routing neighbors no longer reads
  the number of routes; `cli/linklens_snmpdump.sh` no longer reads the routing tables. `install.sh` deletes nothing
  from the template in Zabbix: to stop walking the routing tables, delete the discovery rule "LinkLens: routing table"
  of the template "LinkLens LLDP by SNMP" (or import the template in the frontend with "Delete missing" checked).

Security and fixes:

- Template: an LLDP / CDP text of a neighbor (system description, system name, port description) with line breaks can
  no longer add rows to the SNMP walk of the switch. Any device plugged into a port chooses these texts: a system
  description with lines such as `.1.3.6.1.2.1.2.2.1.3.900001 = INTEGER: 6` added a port that does not exist (with its
  items) or a neighbor on another port. The lines of a quoted text are now part of the text, in all the walks of the
  template.
- Template, trigger "Link down": a port that loses its link is also reported when the device says notPresent or
  lowerLayerDown (a pulled SFP or line card, a member of a link aggregation), not only down, and only while its admin
  status is up: shutting the port down resolves the problem. A change between down, notPresent and lowerLayerDown is
  not a new problem.
- Template: the traffic graph of a port whose name another port of the device has too is named with its ifIndex
  ("Port Ethernet Interface (3): Traffic"). Before, Zabbix could not create the graphs of such a device ("Graph
  already exists"). Other graphs keep their names.
- Template: the default of `{$LINKLENS.IFNAME.NOT_MATCHES}` leaves out `Vl`, `Lo`, `lo`, `Nu`, `Po` and `Tu` only
  before a digit (`Vl10`, `Lo0`, `Tu1`), next to the name `lo` and the names that begin with `Loop`, `loop`, `Null`
  and the words it had, so that a port named "Lobby-AP" or "Local Area Connection" is no longer hidden.
- `install.sh`: the template update leaves the macros of the template alone. Until now it deleted the macros you
  had added to the template (`{$SNMP_COMMUNITY}`, a macro with a context such as
  `{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/48"}`) and made a secret macro of the template a text macro without a value.
  If an earlier update did this, the copy of the template it wrote to `/var/tmp` has the deleted macros (not the
  values of secret macros).
- `install.sh`: when it updates the template, a macro that still has the default value of an earlier version gets the
  new default (it says "macro ... has its new default value"), and a macro new in this version is added; a value you
  set stays, as before. Until now the earlier default was put back, so that a corrected default never reached an
  installed template.
- Template: a UTF-8 text cut inside its last character (devices cut an ifAlias or an LLDP text to its length in
  bytes) or with a line break or tab is shown as text, without the cut character, instead of as bytes
  (`e6:97:a5:...`). The same LLDP-MIB neighbor kept under two time marks is shown once on its port.
- Network devices not in Zabbix: a neighbor that announces a management address of 0.0.0.0/8, loopback, link-local
  (such as 169.254.169.254), multicast or broadcast is not offered as a new host (module and CLI `discover`).
- Map: a link of a device or area with a backslash (`/\host`, `\\host`, which browsers open as `//host`, another site)
  is not accepted (module, page and CLI).
- CLI `work verify` (Pro): a record whose work ID was changed in `work.json` no longer passes as one without
  acknowledgements in Zabbix; the acknowledgements are looked for by the ID given with `--id`.
- CLI: a layout or front panel file with a lone surrogate (`\ud800`) is reported as not valid JSON (as by the module)
  instead of ending with a traceback.
- Cisco MAC address table (external check `linklens_ciscofdb.sh`): the SNMPv3 credentials can be kept in a profile, a
  Net-SNMP file on the Zabbix server or proxy (`/etc/zabbix/linklens/snmp/<name>/snmp.conf`, the macro
  `{$LINKLENS.CISCO.FDB.OPTIONS}` set to `profile=<name>`). The passphrases are then neither in a macro nor on a
  command line (`ps`, `/proc`, the debug log of Zabbix), where any local user of the server could see them. Options in
  the macro work as before. Copy the new script with `install.sh --external-scripts` to the server and each proxy.
- Template: a neighbor's LLDP / CDP text with a character above U+FFFF (an emoji), or cut inside one, no longer makes
  the port table unsupported; a CR alone or U+2028 in a text no longer breaks the row before it; CDP management
  addresses and short port lists that Zabbix prints as UTF-8 text are read; quotes and backslashes in device texts are
  shown as they are. Port details, optical levels and the VLAN names of the port table are limited in bytes, not
  characters (VLAN names in non-Latin letters could make the first part of the port table too large to store), and
  the device's own system name and chassis ID are cut at 255 characters, as those of a neighbor. The MAC address
  table of a switch with very many end devices leaves out the lists of the same ports at every poll (it changed from
  poll to poll, so the value was stored again each time). 4-byte AS numbers given as negative are read; faster on a
  chassis with many VLANs.
- Map layouts: a layout whose entries, with those kept for the hosts the saving user cannot read, are more than a
  layout can have (the settings of 5,000 devices or lines; 2,000 devices, lines, areas or notes added in the editor)
  is refused with "Layout is too large." instead of losing the last ones when it is read; a background image must
  be a PNG, JPEG, WebP or GIF image of at most 4096 px a side; colors are accepted as `#rgb`, `#rgba`, `#rrggbb` and
  `#rrggbbaa`; the spaces around a link are those the browser removes (module, page and CLI agree).
- Zabbix map generation (LinkLens Pro, module and CLI): the label of a line between two devices with several links
  keeps whole links up to the 2,048 characters a Zabbix map label can have (a longer label made the map fail), and
  a map name is cut at 128 characters.
- Zabbix map generation (LinkLens Pro, module and CLI): a generated map is updated only by its owner (in the CLI: the
  user of the API token). Before, a user who could write a map of that name owned by another user had it filled with
  what he may see (labels, shapes, devices that are no hosts), for its owner to read. Such a map is now left as it
  is, with "The map ... belongs to another user and was not changed."; the other maps are generated. If cron
  generates the maps with the token of another user than the one who generated them on the page, change their owner
  in Zabbix or delete them once.
- Zabbix map generation (LinkLens Pro, module and CLI): a map is written in one API call, so a map that Zabbix
  refuses stays as it was (it could be left without its lines), with half the calls. On a front panel map, neighbors
  for which no free place is left are put one below the other, no longer on the same spot. Two maps whose long names
  are the same after the cut at 128 characters are not written one over the other: the second one is an error.
- CLI `netbox` (Pro): `--insecure` turns off the certificate check for Zabbix only; for NetBox there is the new
  option `--netbox-insecure`. An answer that is not that of the NetBox API, a list whose next page was read before
  or more than 10,000 pages end the command with an error that names the page.
- Page: the automatic refresh waits while the page is not shown (another tab of the browser, a minimized window) and
  comes at once when the page is shown again, so that a page left open in the background asks Zabbix for nothing
  and takes no more memory in the browser. The button "Refresh" works as before.
- Page: the distances are the same on every tab, on the map and in its editor. 12 px: between the items of a bar,
  at each side of a separator line, from the frame of a bar, card or table to what is in it, and at the sides of a
  button. 8 px: between a label and its control, between buttons that belong together, and between the blocks of the
  page. 4 px: between a check box and its text. Every button, select box and input is 24 px high (the button of the
  front panel layout editor, the choices and colors in the panel of the map editor were 22 px). The line above a list
  (how many it has, the counts of a comparison with a CSV) is 32 px high with or without a button, with its actions
  at the right end; the texts of the bars, cards and tables start at the same place. On the map, the dot for unsaved
  changes is on the corner of the layout box: it took room next to it also while not shown, so "Save" was 29 px from
  the layout box.
- Page: a text being typed with an input method (Japanese, Chinese, Korean) is no longer lost when the page reloads
  its data, and a field being typed in (a date of the change history, a message) is kept: the page shows the data it
  reloaded when the field is left or after 15 seconds without a key. A number with one decimal (optical levels, PoE
  watts) is rounded the same way on the page, in the CSV and in the CLI. The tooltip of the age of a device's data
  ("5 min ago") has the time in the time zone of the Zabbix user, as the other times of the page, not in that of
  the browser.
- Front panel layouts: the editor says "Layout is too large." before it saves a layout that the module would refuse
  (more than 2,000 groups, 5,000 hidden ports or 128 KB). A group name or a port pattern can have 255 characters
  (module, page and CLI agree).
- Unused ports (LinkLens Pro, the page and the CLI `unused`): a port without a recorded day of use is listed as unused
  for N days only when the use of its host's ports has been recorded for that long. Before, every port of a switch
  added last week was "unused for 90 days". The CLI prints the number of ports left out on standard error.
- Template (LinkLens Pro): the items "Last day link up" and "Last day with traffic" are no longer "not supported" after
  a failed SNMP poll. Those of a port not in use stayed so until its next use, although their values were right. An
  item that is "not supported" when the template is updated is so until the next use of its port.
- CLI `work verify` (Pro): the acknowledgements of a work are looked for by its ID on every cabling change in Zabbix,
  whatever the times and hosts in `work.json` are. A record that lists cabling changes without an acknowledgement in
  Zabbix is NG. A record without cabling changes, which Zabbix has nothing to check against, ends with "NOT
  VERIFIED" and exit code 3 instead of "OK"; with `--no-zabbix` the last line says that only the files were
  checked. In the acknowledgement message a work ID is one word (a space is written as `_`), so that the work "WO-1"
  no longer takes the acknowledgements of "WO-1 b". `work begin` does not start a work whose ID already has
  acknowledgements in Zabbix (those of an earlier work with that ID would make the new record fail).
- Comparison with a CSV (LinkLens Pro; the page, the CLI `diff` and the diff of `work end`): the rows of a port with
  several neighbors are paired by neighbor (chassis ID, port ID, system name), so a CSV exported in another sort
  order no longer shows rows that did not change as changed. On the page, a CSV exported with every interface is
  compared with every interface (the interfaces that are no physical ports were "Removed"), and the new check box
  "Only ports in the CSV" leaves out the ports the CSV does not have (with a CSV exported with a search or filters,
  all the others were "Added").
- CSV export of the port list and of the unused ports (LinkLens Pro): the file is saved without leaving the page. An
  error or an ended session is shown in the toolbar instead of taking the place of the page, and a scope of many
  hosts no longer fails with HTTP 414.
- Large installations (LinkLens Pro): the server writes the comparison with a CSV and the Excel workbook piece by
  piece (they could reach the memory limit of PHP); the dashboard widget reads the values of the items it shows
  only, also where its item patterns match more than 10,000 items; Zabbix map generation no longer posts the
  background image of the layout.
- Location history (LinkLens Pro, the page and the CLI `find --history`): a first or last time that could differ
  because not every value of the period was read is shown as "... or earlier" / "... or later".
- CLI `snapshot` and `work begin` (Pro): the directories they create have the mode 0750 (less the umask).
- CLI: a file it writes (`-o`, snapshots, work records, CSV) goes to a temporary file that then takes its place, so a
  failure leaves the file as it was and a symbolic link at the path is replaced, not followed. A new file can be read
  by its owner and group only (mode 0640, less the umask: the files have host names, addresses and the cabling); a
  file that exists keeps its mode and group. An HTTP redirect of the Zabbix API is not followed (the API token is not sent to the
  address it names): the CLI stops and names the URL to give. `cli/linklens_snmpdump.sh` makes its temporary file
  with `mktemp`, readable by its user only. A blank or line break around the API token (`ZABBIX_TOKEN`, `--token`) is
  not part of it.
- Front panel layouts: a group can be the bottom row below the group before it ("Place this group below the group
  before" in the editor, `"below": true` in a layout), each of the two in one row, on any device. The rows of some
  devices are two groups: LAN1 above LAN2 on a Yamaha RTX3510, numbered from left to right in each row. The front
  panel maps of Zabbix map generation (LinkLens Pro, the module and the CLI) place the two groups the same way.
- Template: the discovery rule "LinkLens: physical port discovery" reads the port table of each poll. After a
  template update it could fail for up to an hour with "invalid value for preprocessing step #4 ... {#MAXBPS}" (the
  table it read was the one from before the update); the items stayed.
- Template: a port with hundreds of CDP neighbors (a hub or a flood of announcements) no longer makes the port table
  unsupported by its preprocessing time (1,000 rows: 22 s before, 0.04 s now); the optical levels of a chassis that
  holds thousands of sensors itself are read faster. The allowed VLANs of a Cisco trunk whose octets Zabbix gives as
  UTF-8 text are read from those octets (some VLANs were wrong).
- `install.sh`: a second run for Docker with another `--layout-dir` stops instead of adding a second mount for the
  same directory of the container; the directory of the host taken from an existing mount is checked as one given.
  A path given with `--layout-dir` or `--host-dir` may no longer have `$` (a variable in the Compose file), a
  backtick, a single quote or a control character.
- Search box: a click with the mouse on "Where is a device connected?" opens the lookup (a slow click did nothing).
  The links "Seen from" of the network devices not in Zabbix open the port. A late answer no longer puts back the
  text typed before, and a jump to a host is no longer lost when a refresh comes at the same time.
- Network devices not in Zabbix: "Add to Zabbix" cannot be sent twice. At most 100 devices are added at once; the
  others stay checked, for the next click. A device whose ARP address is empty or no IPv4 address is no longer taken
  for a host that has a DNS name only (module and CLI).
- Port list: the column headers sort with the keyboard too (Tab, then Enter or Space); the list goes back to its
  first page when the search changes on another tab.
- Front panel layouts: a port without a name (no ifName, no ifDescr) is not offered for hiding (the layout could
  not be saved then), and port and neighbor names with tabs or line breaks no longer make a layout unsavable. Enter
  on a port in the editor no longer hides it.
- Map layouts: saving no longer overwrites what the layout keeps for a device or subnet that was not on the map when
  the layout was loaded (a device not in Zabbix that came back, another host filter): the editor sends what it was
  shown, and the module keeps the rest as stored. An edit made while a save runs stays unsaved; a layout of more than
  5,000 devices is refused with "Layout is too large." before it is sent. In the editor, a click on an LLDP device or
  line no longer marks the layout changed, Delete and Ctrl+Z during a drag no longer throw, undo leaves the display
  settings as they are, the map fits a resized window in full screen, Esc steps back one thing at a time, and the
  dot for unsaved changes stays on the layout box after a drill-down.
- Map: three lines instead of two between a stack and a switch connected to two of its members, when both ports of the
  stack have the same description (one line too many also where a link aggregation and its port have the same
  description). The other end of a link is found by its port ID first, and by its description only where no port has
  that ID. The same in the CLI and in the maps, workbooks and draw.io files made from the map (LinkLens Pro).
- Map: the hosts after a switch whose statistics claim too many port rows are shown (the map stopped at it); the
  automatic placement of thousands of devices is faster. LLDP / CDP texts are cut at 255 characters (module and CLI),
  so that a generated Zabbix map is no longer refused for a long label. The map editor's port list and the CLI
  commands `find` and `discover` read about a third of the API data they read before.
- CLI: `--insecure` also works with `REQUESTS_CA_BUNDLE` / `CURL_CA_BUNDLE` set (`--netbox-insecure` too); a CSV
  never has a NUL character; a catalog file that cannot be read gives a warning instead of a traceback; `-o
  /dev/stdout >> log` appends to the log instead of emptying it; numbers in item values are read as the module reads
  them (`1e3` is 1000).
- New devices (LinkLens Pro): whether a device is new no longer depends on which switch was read first (a switch
  still learning its first 7 days listed it before one that knew it); the addresses read in one update are bounded,
  so a registry can no longer outgrow the memory limit of PHP. The user who acknowledged is shown as "Inaccessible
  user" to a user who cannot see that user, and to guests.
- Zabbix map generation (LinkLens Pro, module and CLI): a topology map of thousands of devices fits the 65,535 px a
  Zabbix map can have (more devices per row); colors `#rgba` are used; two maps of one run with the same name are an
  error instead of one written over the other. The CLI always looks up the triggers of the ports, so a value of an
  item can no longer set the triggers of the map's lines.
- CLI (LinkLens Pro): `diff -o -` writes to the standard output; two work IDs that differ only in characters that
  cannot be in a directory name get directories of their own, an empty ID is refused; `work end` writes the end of
  the work before it acknowledges, so a second `work end` after a failure acknowledges the same changes; a hand-edited
  `work.json`, server list or token file that cannot be read is an error message, not a traceback.
- Page (LinkLens Pro): the comparison with a CSV and the change history no longer ask the server again for each page,
  sort or filter of the list; another host filter clears the lists of the other hosts at once. A CSV to compare with
  is refused above 50 MB ("The file is too large."), an empty or unreadable file is told, and the error line at the
  end of an interrupted export is not taken as a row. "Acknowledge" can be clicked again after the list was redrawn
  while one was sent. The dashboard widget keeps a selected device that is no host and fits the map when its devices
  change.

## 1.5.2 (template 7.0-17)

Import the new template after updating the module.

- Network devices not in Zabbix: the list has the switches and routers first, then the access points and the
  virtualization hosts (devices that announce a MAC address as LLDP port ID, such as ESXi), each by management address.
  In a data center the hypervisors could fill the 500 rows of the list before the switches and routers were shown.
  The CLI command `discover` lists them in the same order.
- Excel workbook (LinkLens Pro): the sheets of the device list and of the lines between devices are named "Device list"
  and "Cabling" (in Japanese 機器一覧 and 結線表, as in the documents of a network), not "Devices" and "Links". The
  counts on the cover keep their names.
- Front panel: the connection list of a Yamaha RTX router has the ports of its built-in switching hubs one by one, as
  the panel draws them ("LAN1.1" .. "LAN1.4"), not one row per hub: an RTX3510 had 4 rows (LAN1 .. LAN4) for its 10
  ports. The neighbors of a hub are on its one port that is up; when several are up (which one is not known), on a
  row of the hub itself, before its ports. The traffic of a port of a hub is the one of the hub, marked "(LAN1)". The
  counts above the tabs (ports, link up, link down) count the ports of the hubs one by one too, as the header of the
  device does. The port list and its CSV stay one row per interface. Other devices are counted as before.
- Find: a device that sends LLDP / CDP is found on the ports that see it as a neighbor, by its system name (or a part
  of it), its management address (or the start of it) or its chassis ID / port ID (a MAC address, or a part of one).
  The results have a table of their own ("LLDP / CDP neighbors") after the one from the MAC address tables. Before, a
  device was found only when a MAC address table listed its address on a port, and by IP address or host name only
  when an ARP table in scope had that address: a device seen by LLDP was often not found, and one not in Zabbix never
  by its name. The CLI command `find` lists these ports too (column "Neighbor").
- `cli/linklens_snmpdump.sh` also reads the routing table of RFC 1213 (ipRouteTable: destination, interface, next
  hop, type, protocol, mask), after the other large tables. It shows whether a device without IP-FORWARD-MIB (Yamaha
  RTX) has a routing table the path between two addresses could use. The template does not read it.
- Device: the serial numbers of all members of a stack are shown ("A1, A2"), not only the first member's. The module
  and the CLI keep up to 200 characters of it (64 before).
- Page: a refresh of the front panels or the port list left the listeners of the headers that follow the scrolling of
  the tables drawn before until the next scroll: a page left open on a wall display took more and more memory.
- Map editor: a port list of a host chosen before another one, answered later, is no longer offered for the other one
  (a line was bound to a port of the wrong host). Saving or deleting a layout while another one was opened no longer
  marks the other one as saved under the first name. A text dropped on the map that is not a kind of device is ignored.
- Layouts: a hand-added device, line, area or note whose id is not one of its kind ("h:12", the id of a device of the
  map, in a layout imported or saved by hand) or repeats one gets a new id (page, module, CLI): it could take the
  place of the device. The module refuses a layout text with more than 100,000 objects and arrays or 500,000 values
  before reading it (a text of 6 MB in tiny objects took hundreds of MB of PHP memory). Super admins can save layouts
  when other users have saved 500. A layout file that cannot be read has no known owner: only Super admins change or
  delete it. The subnets of the L3 view named after a device that is not a host (a device found by its MAC address)
  are checked against the hosts the user can see, as the others. Names with spaces around them are found when a
  layout is opened or deleted.
- CSV files: cells that start with = + - @ after spaces, with the full-width ＝ ＋ － ＠ (taken as formulas by
  Japanese Excel) or with ' are guarded with ' too; reading a CSV for a comparison takes the guard away again (a
  description "'-test" was reported as changed).
- Map: the VLAN choice reads the names of the VLANs once per data, not for each VLAN after each edit.
- install.sh: runs Python in isolated mode (a json.py in the current directory was imported, as root), refuses a
  redirect of the Zabbix API (it would carry the API token to the address it names), prints the names of the macros
  it keeps, not their values (SNMPv3 pass phrases), and makes its directories next to the modules with mktemp.
- CLI: `netbox` follows only next pages on the server of NETBOX_URL (a next page "@other.host/..." was requested on
  another server, with the token) and stops at a page it read before; `--limit` takes 1 or more; an answer of the
  Zabbix API without result and error, and a CSV that cannot be read (`diff`) are reported as errors, not as a
  traceback.
- `linklens_snmpdump.sh`: a setting that is not a number (LINKLENS_DUMP_TIME, ...) is refused at the start.

Template 7.0-17:

- Bandwidth utilization: a port without speed (ifHighSpeed 0: management ports, bonds) had 100 times its traffic in
  bits per second as utilization: "High bandwidth usage" fired on it and did not end. It is 0 there.
- Port table: a local LLDP port named "constructor" or "__proto__" (any case) made the port table item unsupported,
  and with it the neighbors and the port discovery.
- ARP and MAC address tables: an address whose octets are all printable characters, which net-snmp prints as text
  ("*ABCDE"), was left out.
- Port table: the VLAN port lists are decoded once (twice before, without skipping empty octets): a chassis with 4,094
  VLANs and 2,000 ports took about 11 s. Neighbors with the same name and port are in one order on every engine.
  Device: only the first 1,000 characters of sysDescr are read (a much longer text could stop the script).
- Port discovery: runs again only when the ports it finds change (a port added, renamed, of another speed), not on
  every link up or down.
- `linklens_ciscofdb.sh`: SNMPv1 options are refused (snmpbulkwalk cannot use it). When the first two VLANs give no
  answer and nothing was read, the other VLANs are not tried: the item reports the access needed to the VLANs before
  the timeout of the item, instead of a timeout.

- Device model, serial number and version, checked with walks of 23 real devices:
  - Allied Telesis AlliedWare Plus without a stack (x230, x330, x530L, ...): no model, serial number or version was
    shown. ENTITY-MIB has the base ("Base") there in a module at the top ("Unit"), not in a stack member.
  - Allied Telesis SwitchBlade x8100: no model or serial number. Its chassis "SBx8100" holds the chassis "AT-SBx8112"
    with the serial number; the version, on a card only, is taken from sysDescr ("Version 5.5.6-0.1").
  - NEC QX stack: counted as 1 member (its chassis have no model in ENTITY-MIB), now 3; the description of the chassis
    ("QX-S5628GT-4X2Q Software Version 7.3.24") is no longer shown as the product name.
  - APRESIA ("Hitachi Cable Ethernet Switch Apresia3424GT-SS Ver.7.18.01") and Buffalo ("BUFFALO BS-GS2016P"): the
    model from sysDescr, and the version "Ver.7.18.01".
- MAC address table: Allied Telesis AlliedWare Plus gives the addresses learned on a link aggregation port 0. When the
  device has one link aggregation (IEEE8023-LAG-MIB), they are taken as learned there: an edge switch with its uplink
  over a link aggregation had most of its table left out (x530L: 32 of 35 addresses, x230: 351 of 404). The MAC
  address table item also walks dot3adAggPortAttachedAggID. With more than one link aggregation they stay left out.
- Link aggregation: APRESIA gives the number of the aggregation (1) as its aggregator, not its interface: its members
  were shown in the aggregation "Fastether-1" (port 1). An aggregator that is an Ethernet port not attached to itself is
  now the n-th interface of type ieee8023adLag.
- LLDP: a management address 0.0.0.0 (network cards of servers) is none; another address of the neighbor is used.
- Cisco, checked with the recordings of 112 Cisco devices (IOS, IOS XE, IOS XR, NX-OS, Small Business):
  - Transceivers: the type was not shown for most transceivers of Cisco IOS XE, IOS XR and NX-OS. Now also the types
    IOS XE gives ("GE T", "GE LX", "10GE SR", the direct attach cable "10GE CU3M", the active optical cable
    "10G AOC2M"), the Cisco part numbers GLC-... and QDD-..., the model of a breakout cable ("QSFP-4X10G-AOC3M"), the
    transceiver that holds its port (IOS XE routers), the one two levels below its port (IOS XR: port > "slot mau" >
    "module mau"), and the entity "Transceiver(...)" of NX-OS (its model). A description longer than 40 characters is
    cut at a comma or a space ("1000BASE-LX/LH SFP transceiver module"). Checked against 458 recordings of other
    vendors: no other transceiver changed.
  - VLAN: Cisco Small Business (Sx350 / Sx550X, CBS350, Catalyst 1200 / 1300) gives the PVID 1 on access ports of
    other VLANs and on trunks with another native VLAN: the port tables showed VLAN 1. A PVID of a VLAN the port is no
    member of, or the PVID 1 on a port that sends VLAN 1 tagged, is now the one VLAN the port sends untagged.
  - Device: Cisco Small Business stacks (also Eltex MES) were counted with their empty places (4 or 8 members for one
    switch); IOS XE shows the version without the code name of the release ("16.6.7", not "Everest 16.6.7");
    IOS XR without ENTITY-MIB had no version ("Version 5.3.4[Default]").
- Other vendors, checked with the recordings of 660 devices (LibreNMS):
  - Device model, serial number and version: of the 660 devices, the model of 250 (204 before), the serial number of 145
    (78) and the version of 282 (78) are now the ones LibreNMS expects. New sources: the vendor MIBs of Juniper
    (jnxBoxDescr, jnxBoxSerialNo), MikroTik, TP-Link, Zyxel and Moxa, and for the serial number also of Brocade /
    Ruckus, D-Link, Extreme VOSS, NETGEAR, HPE ProCurve, Dell Force10 and IP Infusion OcNOS; RMON probeSoftwareRev
    (D-Link) and entPhysicalFirmwareRev (Edgecore and other switches of the ISS family) for the version; and sysDescr in
    more forms ("Software Version: X", "Version 8.5 (CE6850 V100R005C10)" as "8.5 V100R005", "JUNOS 18.4R3",
    "TiMOS-B-16.0.R6", "Serial No.: X", "(MODEL: X)", RouterOS and SwOS). A version number or a hash in
    entPhysicalModelName is no longer shown as the model.
  - MAC address table: Huawei VRP switches without the table in Q-BRIDGE-MIB and BRIDGE-MIB had none. It is read
    from HUAWEI-L2MAM-MIB (hwDynFdbPort) there.
  - VLAN: Juniper Junos gives the ports of a VLAN as a list of its own numbers ("516,517"), not as a port list:
    wrong ports were shown as members. Its VLAN members and names are no longer read; the PVID is still shown.
  - Transceivers: the type of a transceiver of H3C / HPE Comware without it in ENTITY-MIB
    (HH3C-TRANSCEIVER-INFO-MIB hh3cTransceiverType, "1000_BASE_LX_SFP").
- MAC address table: the addresses of status "mgmt" (static entries) are kept. Allied Telesis AlliedWare Plus reports
  the devices on its ports so, and most of its table was dropped: of 42 addresses of an x530L 1 was kept, and an LLDP
  neighbor on an access port was not found by its MAC address. A static address is kept only on a port that is a
  bridge port or an interface. The addresses AlliedWare Plus learns on a link aggregation have no port (0) and are
  still left out.
- LLDP: the capabilities of a neighbor (bridge, router, ...) were lost when the device sends them in one octet that
  net-snmp prints as text (`STRING: "("` for bridge and router; Allied Telesis AlliedWare Plus). Such neighbors had no
  capabilities: "Network devices not in Zabbix" did not list them, and the map did not tell switches from routers.
- Allied Telesis AlliedWare Plus (x530L, x930, ...): no model, serial number or software version was shown. These
  devices have no chassis in ENTITY-MIB: the model is the name of the container "Base" in the stack member, with the
  serial number and version there; a stack counts its members. The item `linklens.device` walks entPhysicalName too.
- Transceivers: a module in an SFP slot that does not say it is a transceiver (Allied Telesis: the 10GBASE-T module
  AT-SP10TM in the slot "SFP-PLUS") is marked with its model.
- VLANs: a PVID of 0 (a trunk without a native VLAN, Allied Telesis) is no PVID: shown as "-", not "0".

## 1.5.1 (template 7.0-14)

Import the new template after updating the module.

- Front panel layouts: users whose role allows "Create and edit maps" can change how the ports of a device they have
  write permission to are arranged on its front panel, with the pencil button of the device on the Front panel tab.
  The editor shows the panel as it will be drawn, starting as it is drawn now, and the ports are rearranged in it.
  They are in groups of the same name prefix (`Gi1/0/`, `Te1/1/`, ...): a group is moved by dragging its name onto
  another one, the ports from a port on by dragging that port (next to another group they are a group of their own;
  next to the ports before or after them, ports of that group); a click on a port hides it or starts a new group from
  it. Below the panel is one set of settings, of all groups or of the group clicked in the panel: the rows of the
  ports (two rows alternating, as before; two rows with the first half on top; one row), a gap after every so many
  ports and the chassis: for all groups of a stack or a chassis with slots, one chassis or one per stack member or
  slot (each first number of the port names, 2 in `Gi2/0/1`, on a chassis of its own, with its number; the
  arrangement of one member is then used for all, so that a layout fits stacks of any size; onto a group of another
  member or slot only what is dragged goes, and the members have arrangements of their own from then on); for one
  group, its label and "Start a new chassis with this group". A layout is
  saved for the model of the device (used for every device of the model) or for the host only (which comes first), and
  can be deleted again; ports it does not name follow in the automatic arrangement. It is used for the front panels of every user and by the dashboard widget.
  In LinkLens Pro the front panel maps of Zabbix map generation follow it too (the page, and the CLI command `maps`,
  which reads the layouts from the layout directory). New actions
  `linklens.panel.save` and `linklens.panel.delete` ("Create and edit maps" and write permission to the host; the
  hosts of the view `face` have `editable` for such a user); the layouts are `panel_<hash>.php` files in the layout
  directory. The automatic front panel is as before. 32 new messages in every language. `tests/test_panel.py` checks
  how the page arranges the ports of a layout, and what the module saves of a layout.
- Template 7.0-14: a very long text from a device (its description, the name of a VLAN or an LLDP capabilities value)
  or from a CDP neighbor (Device ID, platform) could keep the preprocessing of the walk busy for seconds. These texts
  are now cut to their length in the MIB before they are read.

## 1.5.0 (template 7.0-13)

Import the new template after updating the module.

- SNMPv1 is no longer supported: use SNMPv2c or v3. The macro `{$LINKLENS.LLDPV2.OID}`, which SNMPv1 hosts needed,
  stays: set to `1.3.6.1.2.1.1.5` it leaves LLDP-V2-MIB out of the walk on a host where that walk is slow.
- Reporting problems: `cli/linklens_snmpdump.sh` reads, in one run, the SNMP values a report needs: every OID the
  template reads and the private MIB of the maker of the device, each table stopped after 60 s or 20,000 lines and the
  run after 5 minutes, with its progress shown. The guide ("Reporting problems": how to run it, its limits) and the
  issue templates use it instead of a list of OIDs without the device model, the port details, the VLANs of Cisco, the
  MAC address and ARP tables, the routes and the private MIBs. The guide has no section for developers any more.
- Editions: the CSV export of the port list is a LinkLens Pro feature now, on the page (the "CSV" menu of the port
  list) and in the CLI (`csv`, `snapshot`), like the comparison with an earlier CSV. In the free edition the "CSV" menu
  shows "Export CSV" and "Load CSV to compare" marked "Pro" (they open the Pro notice) and the CLI commands end with
  the Pro notice (exit code 2). The text of the Pro notice names the CSV export (every language).
- Editions: the code of the Pro features is in files of their own, which the free edition does not have: on the page
  `linklens_pro.js` (CSV export and comparison, change history, unused ports, location history, Zabbix map
  generation), `linklens_map_pro.js` (JSON, draw.io and Excel exports of the map) and `linklens_pro.css` (their
  styles); on the server the actions `linklens.csv` and `linklens.compare` (before: the views `csv` and `compare` of
  `linklens.data`, which no longer has them); in the CLI the rows and files of the port CSV (in `linklens_pro.py`).
  What only the dashboard widget uses is in the widget module: its map data (problems by the widget's filter, item
  values, traffic over a time period: `includes/MapData.php`) and what it draws on the map (problem names, the
  hosts to highlight, item values: `assets/js/linklens_map_overlays.js`). The build of the editions also checks that
  the free edition defines no function that only Pro files use. The demo page of the public repository shows the
  free edition.
- Editions: the network devices not in Zabbix are in the free edition now: the list on the Find tab, "Add to Zabbix",
  and the CLI command `discover` (with `--register`). The cron example of the free edition keeps its `discover` line.
- Map: the "..." button is now "Export", with an icon and its name like "Display" beside it. Its menu is grouped by
  use, with a line between the groups: "Save as image" and the draw.io and Excel exports; "Generate Zabbix maps"; the
  JSON export and "Import layout from JSON". "Reset view" left the menu: "Fit to view" with the zoom buttons on the
  map does the same. One new message in every language ("Export").
- Map: "Generate Zabbix maps" moved from the toolbar of the page into the "Export" menu of the Map tab (users whose
  role allows "Create and edit maps"; grayed out and marked "Pro" in the free edition). The dialog opens above the
  map and closes when another tab is chosen.
- Map (LinkLens Pro): "Export as Excel workbook" in the "Export" menu saves a document of the network as an .xlsx file,
  in the language of the page (with the font Excel uses for Japanese, Korean and Chinese; right to left in Hebrew
  and Persian; 43 new messages in every language), laid out as network documents usually are: a cover (A4
  portrait, one page wide), the map image of the view shown (light colors, one A3 page), the device list
  (management IP, model, product name, serial number, software version, port counts, host, host groups, system
  description, Notes; the long texts wrap), the cabling table (one row per line of the physical view: End A and End
  B side by side under their names, each with device, port, management IP, VLAN and tagged VLANs; then speed, LAG,
  how the line was found, label, Notes) and one sheet per device: its fields (host, management IP, model, serial
  number, host groups, software version) above its port management table (one row per physical port: port,
  description, status, speed, port mode (trunk with tagged VLANs, else access), VLAN, tagged VLANs, under "Neighbor"
  its name, port and management IP, and an empty Notes column to write in). Device names link to their sheets.
  Every sheet starts with a dark title band (the port counts of a device on its sheet); the tables have a blue header
  (two rows where columns are grouped: the group names above, merged over their columns) with a filter, light
  borders and alternate rows shaded, no grid lines, port states in color (up green, down gray, disabled red) and the
  Notes columns shaded as fields to write in. The header (and the device and port columns) stay in view when
  scrolling; printed, the tables are landscape, fitted to the page width, with the header on every page. New action `linklens.workbook` (Pro). The "CSV" menu of the port list ends with a note that the workbook
  (with the port management table of each device) is in the "Export" menu of the Map tab, marked "Pro" in the free
  edition (one new message in every language).
- Map editor: lines with right angles. A line's "Line shape" is "Curved" (as before: straight, or bent with the handle in
  its middle) or "Right angle" (horizontal and vertical segments with rounded corners; the handle moves its middle
  segment); "Right-angle lines" in the edit bar gives right angles to the lines whose shape was not chosen. Which way
  a line turns first follows the arrangement (layered top to bottom: down first; left to right: sideways first);
  parallel lines between two devices run side by side without crossing. Also in the L3 view, the dashboard widget and
  the draw.io export (orthogonal edges); Zabbix map generation keeps straight lines. "Straighten" makes a line
  straight whatever its shape. Layouts keep the shape of their lines (links, custom_links, l3_links: "shape") and the
  setting (settings.elbow). Four new messages in every language.
- README: `README.md` and `demo/README.md` are in English now, the Japanese ones are `README.jp.md` and
  `demo/README.jp.md` (they were `README.md`, with the English ones in `README.en.md`).
- Traffic: a rate of more than 110 % of the port speed is discarded instead of stored (bits received / sent, and so
  the utilization). The limit is set per port by the port discovery (`{#MAXBPS}`); ports without a known speed have
  none. Items already discovered get it at the next run of the discovery (at the latest after an hour).
- Front panel: a click on the model of a device keeps its tooltip open, so that the serial number, the software
  version and the other values can be selected and copied. A click elsewhere or Escape closes it.
- Map: a click on a device (or a line) keeps its tooltip open in the same way. The tooltip of a device has a button
  "Open front panel" ("Open link" for a device with a link), and a double-click on a device opens its front panel at
  once, as a click did before. The link badge of a device and the title of an area still open their link on a click.
- Map editor: Shift+click selects several devices (Shift+click on a selected one takes it out). Dragging one of them,
  or the arrow keys, moves them together in one undo step; Delete removes them all (devices found by LLDP are hidden).
  A click without moving on one of them selects that device alone.
- Map: automatic arrangement. The core of a network (the first layer) is its center now: the switch or router with
  the fewest hops to the other switches and routers, with the other switch of a redundant core pair. Before, it was
  every device with the most links to switches, which put the phones and APs of a lone switch above it, and all the
  switches of a cascade side by side in one row with long lines between them. Devices linked within a layer (two
  access switches linked to each other) stay side by side; the layers are further apart where a line to a device far
  to the side would cross the device next to it. "Radial" gives each switch a part of the circle in proportion to its
  devices, so they are around it instead of anywhere on their ring. Zabbix maps generated with the automatic layout
  (page and CLI) have the same layers.
- Map: in the arrangements "top to bottom" and "left to right", the routers, firewalls and Internet lines next to the
  core (by their icon) are placed above it (left of it), with what is behind them further up, when nothing else hangs
  under them: the way out first, as a network diagram is usually drawn. Give a device the router or firewall icon and
  arrange again to put it there.
- Map: a Zabbix host has the capabilities its LLDP neighbors see it advertise (map data: "caps", shown in its tooltip);
  one advertised as a router only (not also as a bridge) gets the router icon instead of the switch icon.
- Port list, cabling change history, unused ports and the connection lists of the front panel: the header of the
  table stays at the top of the page while the table is scrolled.
- Front panel: a button next to the filter opens or closes the connection lists of all the devices on the page.
- Wide tables (port list, connection lists, cabling change history, unused ports) and long front panels: while the
  table goes on below the window, a scroll bar at the bottom of the window scrolls it sideways, so that the columns at
  the right (traffic, utilization) can be reached without scrolling down to the table's end first.
- Map: the map reaches down to the bottom of the window (it was the window's height minus a fixed amount, which left
  an empty band below it or made the page scroll), also after the window is resized.
- Front panel: old data of a device shows as "Data updated 5 h ago" or "Data updated 16 days ago" instead of a number
  of minutes ("23401 min ago"); the badge's tooltip gives the time of the data.
- Port list: the CSV buttons are in one menu, "CSV". It exports the ports as shown (search, filters and sort) or all of
  them, with the columns chosen there (grouped as port, VLAN, neighbor, traffic and details; the choice is kept in the
  browser). The host and the port are always exported, so that the CSV can be loaded to compare. Loading a CSV to
  compare, exporting the differences and ending the comparison are in the same menu; the comparison can also be ended
  from the line that tells about it.
- The buttons that open a menu ("Display", "Auto arrange", "Background image" and the menu of "Save" on the map,
  "CSV" on the port list) and the select boxes of the bars (auto refresh, rows per page, the layout and the VLAN of the
  map, the unused ports' days and kind) have the same arrow at the same distance from their text (it was a text
  character on the buttons and the browser's arrow on the select boxes, which looked different on each). The select
  boxes are as wide as the value shown (in browsers without CSS `field-sizing`, e.g. Firefox: as the longest one).
- Tabs: the arrow keys (and Home / End) move between the tabs, and screen readers announce them as tabs.
- Host names of neighbors break after a dot in a narrow column ("core-sw01." / "example.local"), not at a hyphen
  ("core-" / "sw01.example.local").
- Utilization of a port without traffic: "0 %" instead of "0.00 %".
- Network devices not in Zabbix: "Add to Zabbix" and `linklens_cli.py discover --register` create the host
  disabled, without the SNMP credentials of the switch that sees the device (community, SNMPv3 credentials, the macros
  `{$SNMP_…}` and `{$LINKLENS.CISCO.FDB.OPTIONS}`); the SNMP version and port, the template, host groups and proxy are
  those of the switch. To monitor a device, set its SNMP credentials or other settings if needed and enable the host.
  Every device can be added now: the macro `{$LINKLENS.DISCOVER.NETWORKS}`, which limited the devices that could be
  added (their SNMP credentials were copied), is no longer used and can be deleted.
- Front panel: the built-in switching hubs of Yamaha RTX routers, which IF-MIB has as one interface each (LAN1 and LAN2
  of an RTX3510: 4 ports each), are drawn as their ports "LAN1.1" .. "LAN1.4" with the link state of each, read from
  YAMAHA-RT-INTERFACES (yrIfPhysicalPortTable) by a new item, `linklens.hub` (every `{$LINKLENS.INTERVAL}`). The
  traffic, the details and the port list stay per interface; the number of ports up in the header of the device
  counts the ports of the hubs.
- Network devices not in Zabbix: IP phones that announce a bridge for their PC port (LLDP "Bridge, Telephone")
  and devices that announce a station are no longer listed.

Fixes:

- Front panel: the names of narrow groups of ports (the two ports of "FortyGigE1/0" on each member of an NEC QX
  stack) ran into each other, the last one past the edge of the panel; and when the groups took several rows, the
  names of a row touched the port numbers of the row above; the names of the top row touched the frame of the panel.
  A group is now at least as wide as its name, the rows of groups are further apart, and there is more space above
  the top row. Also in the dashboard widget.
- Map: in the hand-drawn style ("Sketch"), a straight horizontal or vertical line was not drawn at all: most often a
  right-angle line between two devices in line with each other, also a straight line between them. The filter of the
  style covered an area relative to the line, which is empty for a line without width or height. Also in the
  dashboard widget, the image of the map and the Excel workbook.
- Yamaha RTX / SWX: no model was shown ("RTX3510 Rev.23.01.03 (...)" in sysDescr); the model is read from there now, and
  the software version ("Rev.23.01.03") where ENTITY-MIB has none.
- Yamaha RTX: the bridge interfaces (BRIDGE1, ...) were shown as front panel ports; the default of
  `{$LINKLENS.IFNAME.NOT_MATCHES}` excludes them now (`BRIDGE`, as `bridge` and `Bridge` already were). A host or
  template where the macro was changed keeps its value.
- Buffalo BS series (BS-MS2008P): the ports named "Port 1", "Port 2", ... were not shown, as the default of
  `{$LINKLENS.IFNAME.NOT_MATCHES}` excluded every name starting with `Po` (meant for port channels such as Po1). It
  excludes `Po` followed by a digit now, and `Port-Channel` (Arista) as `Port-channel` already was. A host or template
  where the macro was changed keeps its value. These switches report the name set on a port as its ifName: such a
  port is shown as "Port 8" with the name ("CCTV") as its description, in its place among the others, and the SFP+
  port, which they report as fibre channel, is shown too.
- Front panel: when the connection lists of some devices were open and the others closed, a refresh opened all of
  them (they all followed the last one opened or closed). Each list now stays as it was, also when the page is
  loaded again; the button for all the connection lists sets them all, also those of devices on other pages.
- Dark themes: the "admin-down" status and its legend swatch were hardly visible (dark gray on the dark card); they
  have an edge now.
- Device model: the serial number is read by an item of its own, `linklens.device.serial`. Some devices answer the
  serial numbers of their transceivers slowly or not at all (NEC QX stacks: none for the ports of the other members),
  and the walk of the model failed with them; now only the serial number is missing there.
- LLDP-V2-MIB: the walk reads only the remote data of LLDP-V2-MIB (`{$LINKLENS.LLDPV2.OID}` is
  `1.3.111.2.802.1.1.13.1.4` now, was `1.3.111.2.802.1.1.13.1`). The whole subtree included the extension tables,
  which are huge on Comware switches (NEC QX: a row per port and VLAN 1-4094, more than 20 minutes for one walk), so
  the walk of these devices timed out and their ports and neighbors were missing. A host where the macro was changed
  keeps its value. The own chassis ID of a device that has LLDP-V2-MIB only (AlaxalA AX, NEC IP8800) is no longer
  read (its neighbors still find it by name or address); its system name is sysName.
- VLANs: on Comware switches (H3C, HPE FlexNetwork, NEC QX) and Alcatel-Lucent AOS6 the PVID of a port was missing
  or the one of another port, and with it the tagged VLANs. These devices number the PVID table (dot1qPvid) by the
  ifIndex instead of the bridge port; where the two differ (on NEC QX the link aggregations, on other models every
  port) the PVID was read for the wrong port. The table is now read by the ifIndex when more of its rows match the
  ifIndex of a bridge port than a bridge port.
- Buttons such as "Refresh" and the pagers no longer get white text when hovered (hard to read on their light
  background), and no longer stay blue after a click as if pressed.
- A tab remembered by the browser that the page does not have (from another version) showed "Loading..." forever with
  no tab selected; the Front panel tab is shown instead.
- CLI, free edition: `find --history` now answers that it is a LinkLens Pro feature (exit code 2) at once, as the other
  Pro commands do, instead of asking for ZABBIX_URL / ZABBIX_TOKEN or reading every host first.
- Map: "Save as image" failed ("Failed to create the image"), and the Excel workbook had no map image, when a name on
  the map had a character XML does not allow (a control character such as a vertical tab in an LLDP name, or a broken
  character); the draw.io export then made a file draw.io could not open. Such characters are left out of these files
  now. The Excel workbook also removed the character before a broken one.
- Excel workbook: a device whose name starts or ends with spaces and a quote (" 'sw1") got a sheet name Excel refuses
  (it starts with a quote once the spaces are trimmed), and Excel had to repair the file.
- Map editor: a layout JSON file with a setting of another type (`"arrange": true`) was taken as it was, which left
  the automatic arrangement without a style; such a setting gets its default now. Numbers written as text in a layout
  file are read as LayoutStore (PHP) reads them in the browser and the CLI too: decimal only (not `0x10` in the
  browser, nor `1_000` or digits of other scripts in the CLI).
- CLI: a layout file with an integer of hundreds of digits stopped `maps --layout` with a Python error.
- Find tab: when more than 100 addresses match (a part of a MAC address), the addresses listed are those of the
  switches in hostid order, as the CLI lists them, whatever the order of the hosts in the filter.

## 1.4.0 (template 7.0-12)

Import the new template after updating the module (`install.sh` does it when given the API token, see below): the
transceiver types, the timeout of the SNMP walks and the new ways of finding the model need it.

- The type of the transceiver of a port, as the device reports it in ENTITY-MIB ("1000BaseLX SFP", "SFP-10G-SR") or,
  without it, the fiber connector in MAU-MIB ("LC"). It is shown in the port details and the tooltip and in the new CSV
  column "Transceiver" (after "Tx dBm"). On the front panel, a light blue diamond marks the ports with a transceiver
  type or optical levels. The optical levels item reads it and now also walks entPhysicalModelName and ifJackType.
  Ports of devices that report none of these have no mark (the front panel does not tell RJ45 from SFP ports).
- The model of the device is found on more devices that do not report it in ENTITY-MIB: on a later line of sysDescr
  (Comware: NEC QX, H3C), in parentheses before "By" (Ruijie, FS), after the vendor names NEC, H3C, PLANET, EnGenius
  and FS, and when the model is followed by a series, a power supply or "Device" ("GS324TP S350 Series ...",
  "MES2424B AC ...", "SNR-S2985G-8T Device, ...").
- The SNMP walks of the template have their own timeout, set by the new macro `{$LINKLENS.SNMP.TIMEOUT}` (15 s).
  Zabbix applies the timeout to the whole walk of an item, not to each request, and its default of 3 s was too short
  for slow devices or devices with many ports: their items failed with `only partial data received, cannot retrieve
  OID ... timed out`.
- `install.sh` with `ZABBIX_URL` and `ZABBIX_TOKEN` also imports the template, or updates an older version of it.
  Nothing is deleted (items a new version no longer has stay, with their history), the values set on the template's
  macros stay, and the template before the update is exported to `/var/tmp`. A renamed template is not updated.

Security and fixes:

- Network devices not in Zabbix (Pro): a `{$LINKLENS.DISCOVER.NETWORKS}` value set on a template now also applies to
  users who cannot read its template group, as when Zabbix resolves the macro. Before, the module used the global
  value for them. The CLI reads the macro with the permissions of the API token's user, so that user needs read
  access to the template group.
- Map: hovering over a device no longer makes a map with many devices and animated lines flicker. The rest of the map
  is now dimmed immediately, without an animation, and the dimmed lines stop their traffic animation.
- The command that collects the SNMP values for a bug report walks only the LLDP-MIB tables LinkLens reads (some
  devices return tens of thousands of rows of LLDP extension tables).
- A neighbor whose LLDP / CDP system name is only dots or blanks (such as ".") no longer makes the module and the CLI
  read every host in Zabbix (Zabbix ignores an empty search).
- CSV export: cells such as `1/1`, `1/1/1`, `12/31` or `1:1` (port names, for example) are now prefixed with `'`, as
  `10-13` already was, so that Excel keeps them as text instead of turning them into a date or a time.
- Saving a layout whose name is not valid UTF-8 now fails with "Invalid layout name." instead of reporting that the
  layout directory is not writable.

## 1.3.0 (template 7.0-11)

Import the new template after updating the module: the new data comes from its new items.

- Port details: link aggregation (LACP / PAgP), duplex, spanning tree state, PoE and the receive / transmit levels of
  optical transceivers per port, on the front panel, in the "Details" column of the port list and in new CSV columns
  (LAG, Duplex, STP, PoE, Rx dBm, Tx dBm, after "Utilization %"). New trigger for ports that are up in half duplex.
- Cisco IOS / IOS XE: VLANs per port (CISCO-VTP-MIB, CISCO-VLAN-MEMBERSHIP-MIB) and, with the external check
  `linklens_ciscofdb.sh` and the macro `{$LINKLENS.CISCO.FDB}`, the MAC address table read VLAN by VLAN.
  `install.sh --external-scripts DIR` installs the script.
- New "Find" tab and CLI commands `find` and `path`: the switch port a device is connected to, from its MAC address, IP
  address or host name, and the path between two IPv4 addresses following the routing tables (IP-FORWARD-MIB, read on
  devices with at most `{$LINKLENS.ROUTE.MAX}` routes). For that, the MAC address table item now lists up to 64
  addresses per port (8 before).
- L3 view of the map: lines between OSPF / BGP neighbors, with the state of sessions that are not up.
- The model of the device next to the host name and on the map (ENTITY-MIB, else the model in sysDescr), with the
  serial number, software version and system description on hover.
- Faster with many switches and ports: the map, the port list (also sorted by traffic or neighbor), the CSV export,
  the unused port inventory and the CLI read the latest traffic values from the history instead of one database query
  per item. With 66 switches and 5,558 ports, the CSV of every port takes 0.55 s instead of 4 s.

Security and fixes:

- Network devices not in Zabbix (Pro): a device is added as a host only when its management address is in the networks
  of the new macro `{$LINKLENS.DISCOVER.NETWORKS}` (on the host, a template or global; not set by default: none
  can be added). This is because the host gets the SNMP settings of the switch that sees it, and any device on a port
  can announce any address in LLDP / CDP.
- `linklens_ciscofdb.sh` accepts only the Net-SNMP options of the SNMP version and the SNMPv3 security (and `port=`)
  in `{$LINKLENS.CISCO.FDB.OPTIONS}`, and only an address or a DNS name as the device.
- CLI `work verify` (Pro): the acknowledgements in Zabbix are checked on every host of the period, so a work record
  whose hosts or change count were edited no longer passes.
- LLDP / CDP neighbors: at most 32 per port and texts of at most 255 characters (a port flooded with announcements no
  longer makes the port table too large to store); the module and the CLI also check the stored values.
- The NetBox comparison follows the pages of the answer only on the NetBox server given in `NETBOX_URL`.
- Layouts: link ids of up to 1,024 bytes (long port names of neighbors); a layout saved by someone else at the same
  time no longer loses entries hidden from the user, and an entry sent with the id of a hidden one does not replace
  it; ids such as `constructor` are replaced when a layout is loaded; the names of the users who saved a layout are
  not shown to the guest user and not sent to the dashboard widget.
- A CSV export that fails halfway ends with the error as its last line (no JSON appended to the rows).
- Columns that mix numbers and text sort in a consistent order (empty, numbers, text).
- The unused port inventory reads the hosts in batches and the history in pages of 10,000 values (less memory with
  many ports).
- LLDP / CDP neighbors are matched to Zabbix hosts by name also when their short name starts the names of more than
  5,000 hosts.
- The MAC address tables and the tagged VLANs of the port details are checked when read (tagged VLANs: at most 16,384
  characters).

## 1.2.0 (template 7.0-10)

First public release.

- Template "LinkLens LLDP by SNMP" for Zabbix 7.0 and later: collects IF-MIB, LLDP-MIB / LLDP-V2-MIB, CISCO-CDP-MIB and
  Q-BRIDGE-MIB with a single `walk[]` item and creates per-port items and triggers (link down, high utilization, LLDP
  neighbor changed); also collects MAC address tables, ARP tables and interface IP addresses. Supports SNMPv2c / v3
  (v1 with a host macro).
- Frontend module (Monitoring > Port map): front panels; a port list with CSV export; a map drawn from LLDP / CDP with
  Zabbix problems, maintenance, device search, the Zabbix host menu, a VLAN view, an L3 view and devices inferred from
  the MAC address tables; a map editor with shared layouts, links between layouts, background images and PNG export.
- CLI: port list CSV export (`csv`) and time-stamped snapshots (`snapshot`).
- `install.sh`: installs or updates the module on Zabbix installed from packages or source, and on the official Docker
  images.
- Available in all 35 languages of the Zabbix frontend (following the user's language setting) and in the four Zabbix
  themes.
