# -*- coding: utf-8 -*-
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""
LinkLens for Zabbix - master list of UI messages (English msgids, single source of truth).

  - The English text is the msgid used in the code: tr('...') in JS, I18n::t('...') in PHP, tr('...') in the CLI.
  - Placeholders use {name}; translations must keep exactly the same placeholders (and HTML tags).
  - Translations: tools/i18n/<code>.json  {"lang", "name", "messages": {msgid: text}}, one file per language
    (codes follow the Zabbix locales: base language, or language_REGION where Zabbix has two variants).
  - Counts: a message with {n} can have a form for n = 1 ("1 device", not "1 devices"): ONE below for English, an
    optional "one": {msgid: text} in a translation for a language whose text changes with the count. tr() uses it when
    {n} is 1 (HTML tags around the number ignored). Translations that put the count in a label ("Geräte: {n}") or
    use a counter word need none.
Run `python3 tools/build_i18n.py` after editing: it validates every language and writes module/LinkLens/locale/*.json.
"""

MESSAGES = [
    # ---------------------------------------------------------------- general / toolbar
    "Port map",
    "LinkLens map",  # dashboard widget (module/LinkLensMapWidget)
    "Display",  # widget setting: what the widget shows (Map / Front panel); a noun
    "Loading...",
    "Error:",
    "Cannot parse server response (HTTP {status})",
    "Front panel",
    "Map",
    "Port list",
    "Auto refresh",
    "No auto refresh",
    "30 sec",
    "1 min",
    "5 min",
    "Refresh",
    "Generate Zabbix maps",
    "No target hosts. Select hosts linked to the template \"LinkLens LLDP by SNMP\".",
    "linklens_map.js is not loaded",

    # ---------------------------------------------------------------- free edition (lib/Edition.php)
    "This feature is available in LinkLens Pro.",
    "Zabbix map generation, JSON export and import of map layouts, comparison with a previous CSV, the cabling change history and the unused port inventory are available in LinkLens Pro.",
    "Learn more about LinkLens Pro",

    # ---------------------------------------------------------------- summary / legend / status
    "{n} devices",
    "{n} ports",
    "{n} link up",
    "{n} link down",
    "{n} LLDP connections",
    "{n} neighbors not in Zabbix",
    "{n} problems",
    "Link down",
    "Disabled (admin down)",
    "Unknown",
    "Has LLDP neighbor",
    "Problem (link down detected)",
    "Problem",
    "Problems",  # map: Zabbix problems of a host (tooltip)
    "LLDP neighbors: {n}",
    "In maintenance",
    "lldpRemLocalPortNum cannot be mapped to ifIndex. Check macro {macro}.",
    "LLDP unmapped: {n}",
    "Data updated {n} min ago",
    "No data (waiting for SNMP walk / LLDP collection)",

    # ---------------------------------------------------------------- port detail / tooltip
    "Description",
    "Status",
    "Speed",
    "Tagged VLANs",
    "In / Out",
    "Utilization (in/out)",
    "Neighbor",
    "Traffic graph",
    "In",
    "Out",
    "Utilization",
    "Errors",
    "Port ID",
    "Port description",
    "Chassis ID",
    "Management IP",
    "Capabilities",
    "System description",
    "Not registered",
    "No LLDP neighbor information",
    "Connections ({n})",
    "Port",
    "Neighbor port",

    # ---------------------------------------------------------------- port list / CSV / diff
    "Added",
    "Changed",
    "Removed",
    "Search (host / port / description / neighbor / IP)",
    "Physical ports only",
    "With LLDP neighbor only",
    "Link down only",
    "Export CSV",
    "Ignore filters and export all ports",
    "Export CSV (all)",
    "Load a previously exported CSV (evidence before work) and highlight differences from the current state",
    "Load CSV to compare",
    "Export diff CSV",
    "Clear comparison",
    "<b>Comparison</b> ({file}), ports: added <b>{added}</b> / changed <b>{changed}</b> / removed <b>{removed}</b>",  # counts of ports
    "— no differences",
    "Host",
    "Neighbor management IP",
    "Zabbix host",
    "{n} rows",
    "Only the first {n} hosts are shown. Narrow down the hosts with the host group / host filter.",
    "Only the first {n} hosts are shown. Narrow down the host groups / hosts in the widget settings.",  # dashboard widget
    "Previous page",
    "Next page",
    "{n} per page",
    "Filter by host name / IP",
    "No hosts match the filter",
    "Type",
    "Host|Port|#",
    "Field",
    "Before",
    "After",
    "Not a LinkLens CSV file (columns Host / Port are required)",

    # CSV headers
    "Description (ifAlias)",
    "Neighbor name",
    "Neighbor port ID",
    "Neighbor port description",
    "Neighbor chassis ID",
    "Neighbor capabilities",
    "Neighbor Zabbix host",
    "In bps",
    "Out bps",
    "Utilization %",
    "Zabbix server",  # CSV of several Zabbix servers (CLI --servers): name of the server in the servers file
    "Zabbix server|Host|Port|#",  # diff CSV of such CSVs
    "This CSV has the ports of several Zabbix servers. Compare it with the CLI command diff.",

    # ---------------------------------------------------------------- cabling change history (Pro, lib/ChangeHistory.php)
    "Change history",  # tab
    "From",  # start of the period (a date)
    "To",  # end of the period (a date)
    "Search (host / port / neighbor / acknowledgement)",
    "Not acknowledged only",
    "LLDP neighbor changes (trigger \"LLDP neighbor changed\"). To record who approved one, open its time and acknowledge it with a message.",
    "{n} changes",
    "{n} not acknowledged",
    "Only the newest {n} changes are shown. Shorten the period or narrow down the hosts.",
    "No changes in this period.",
    "Time",
    "Change",  # column: kind of the change (Connected / Disconnected / Changed)
    "Connected",  # a neighbor appeared on a port that had none
    "Disconnected",  # the neighbor of a port went away
    "Neighbor before",
    "Neighbor after",
    "(not in the history)",  # the neighbor before the change is no longer in the Zabbix history
    "Acknowledgement",  # column: who acknowledged the event, when, with which message
    "Acknowledgements",  # CSV header of the same
    "Acknowledged",  # an acknowledgement without a message; CSV header: Yes / No
    "Not acknowledged",
    "Inaccessible user",  # an acknowledgement by a user the reader cannot see (as Zabbix shows it)
    "Event details",  # tooltip of the time: opens the Zabbix event page
    "Event ID",
    "Yes",
    "No",
    "Invalid period (at most {n} days).",

    # ---------------------------------------------------------------- unused port inventory (Pro, lib/UnusedPorts.php)
    "Unused ports",
    "Link not up",
    "Low traffic",
    "Unused",
    "Last link up",
    "Last traffic",
    "Days unused",
    "(not recorded)",
    "Unused for",
    "{n} days or more",
    "All",
    "Search (host / port / description)",
    "{n} unused ports of {total} (link not up {down}, low traffic {idle}) for {days} days or more",
    "{n} physical ports have no usage records (template 7.0-7 or later; the items appear at the next port discovery).",
    "Physical ports",
    "No unused ports.",
    "Ports with no day of link up in the chosen number of days (\"Link not up\"), or no day with {$LINKLENS.UNUSED.BPS} bps (default 10 kbps) received from the device (\"Low traffic\").",

    # ---------------------------------------------------------------- Zabbix map generation dialog
    "Generate / update Zabbix network maps",
    "Kind",
    "Topology map",
    "Front panel (per host)",
    "Link label",
    "Traffic (bps)",
    "Bandwidth utilization (%)",
    "None",
    "Same as the Map tab",
    "Automatic arrangement",
    "Open the Map tab to use its arrangement.",
    "Topology map name",
    "Empty: LinkLens Topology: <host group names>",
    "Create as public map (visible to all users)",
    "Run",
    "Close",
    "Generating...",
    "Created",
    "Updated",
    "({elements} elements / {links} links)",

    # ---------------------------------------------------------------- map editor
    "Switch",
    "Router",
    "Firewall",
    "Server",
    "Wireless AP",
    "PC",
    "Phone",
    "Internet",
    "Other",
    "More",
    "Cancel",
    "Not in Zabbix",
    "Layout",
    "There are unsaved changes",
    "Fit to view",
    "Save as image",
    "Save",
    "Save as",
    "Delete this layout",
    "Edit",
    "Finish editing",
    "Drag onto the map / click to add in the center",
    "Area (floor, room, ...)",
    "Area",
    "Sticky note",
    "Note",
    "Drag from device to device to draw a line",
    "Draw line",
    "Undo (Ctrl+Z)",
    "Redo (Ctrl+Y)",
    "Hidden",
    "Re-arrange LLDP devices automatically",
    "Auto arrange",
    "Layered, top to bottom",
    "Layered, left to right",
    "Radial, core in the center",
    "Grid",
    "Snap to grid",
    "Hand-drawn",
    "Port names",
    "Traffic labels",
    "Flow animation",
    "Line color = bandwidth utilization ({low} low {mid} medium {high} high) / width = speed / dotted = problem or down",
    "Zoom in",
    "Zoom out",
    "Find a device (name / IP)",  # map: device search
    "Show device search",  # dashboard widget setting
    "Highlight hosts",  # dashboard widget setting
    "Link to layout",  # map: a device / area opens this saved layout when clicked
    "URL",
    "Back",  # map: back to the layout shown before
    "Background image",
    "Choose an image...",
    "Adjust position and size",
    "Opacity",
    "The image is too large.",
    "Cannot read the image.",
    "Devices from the MAC address table",  # map display setting, widget setting (devices without LLDP / CDP)
    "Inferred from the MAC address table",  # map tooltip: device / line placed by the MAC address table
    "MAC address table",
    # map: views (physical / L3) and VLANs (template 7.0-10)
    "Physical (L2)",  # map: view switch, the physical connections (LLDP / CDP)
    "IP (L3)",  # map: view switch, the subnets and the routers / L3 switches
    "All VLANs",  # map: VLAN choice, no VLAN highlighted
    "No VLAN data",  # map: VLAN choice without VLAN data
    "L3: also show devices other than routers",  # map display setting (L3 view)
    "Subnet",  # map: L3 view, a subnet (tooltip)
    "Devices",  # map: L3 view, devices in a subnet (tooltip)
    "VLAN mismatch",  # map: a line where only one end has the VLAN, or tagged / untagged differ
    "Tagged",  # map: the VLAN is carried tagged on the line
    "Untagged",  # map: the VLAN is carried untagged (PVID) on the line
    "Placed by its address",  # map: L3 view, device without interface addresses placed by its IP address
    "This subnet is used in several places",  # map: L3 view, a subnet of the same addresses at several sites (tooltip)
    "No IP addresses of the devices yet (template 7.0-10 or later: item \"LinkLens: IP addresses\")",
    "L3 view: subnets and the devices in them · click a managed device to open its front panel",
    "faded = not in this VLAN / {mis} = VLAN mismatch (only one end, or tagged at one end and untagged at the other)",
    "L3 view: drag to place · drag a line to bend it · these positions are kept apart from the physical view",
    "Reset the positions and bends of the L3 view and arrange it automatically.",
    "Full screen",
    "Exit full screen",
    "Right-click: Zabbix host menu",  # map: tooltip of a Zabbix host
    "No devices to display",
    "Drag to draw a line",
    "Drag to bend",
    "Drag to pan · wheel to zoom · click a managed device to open its front panel",
    "Draw line: drag from device to device (Esc to finish)",
    "Drag to place · drag a line to bend it · + to draw a line · Del to delete · double-click to rename",
    "(automatic layout, not saved)",
    "Device:",
    "Line:",
    "Line added",
    "Category",
    "Managed device",
    "Zabbix host (out of scope)",
    "Not in Zabbix (found by LLDP)",
    "Not in Zabbix (found by CDP)",
    "Added manually",
    "IP / note",
    "Lines",
    "Has link down",
    "Label",
    "Line not bound to a port (manual)",
    "Detected by LLDP",
    "Detected by CDP",
    "Auto",
    "Name",
    "Icon",
    "Color",
    "Color (striped = automatic by utilization)",
    "Device (detected by LLDP)",
    "Device (added manually)",
    "Note (IP etc.)",
    "Bind to Zabbix host (problem display, click opens front panel)",
    "Hide",
    "Delete",
    "Reset",
    "e.g. fiber / LAG",
    "Line style",
    "Width",
    "Straighten",
    "Line (detected by LLDP)",
    "Line (added manually)",
    "Port names (both ends)",
    "Start",
    "End",
    "Bind to a port (shows status and traffic)",
    "Solid",
    "Dashed",
    "Dotted",
    "Thin",
    "Medium",
    "Thick",
    "Title",
    "Devices and notes dragged into the area move with it (dashed frame). Resize with the handle at the bottom right.",
    "Add everything inside",
    "Release all",
    "Text",
    "Nothing here",
    "Show again:",
    "Reset the positions and bends of devices found by LLDP and arrange them automatically.\n(Manually added devices, areas and notes are kept.)",
    "Export layout as JSON",
    "Import layout from JSON",
    "Reset view",
    "Cannot get the layout list:",
    "There are unsaved changes. Discard them and switch?",
    "Not found",
    "Failed to load:",
    "Save with a new name",
    "Layout name",
    "{name} copy",
    "Network diagram",
    "\"{name}\" already exists. Overwrite?",
    "Another user ({user}) has updated this layout. Overwrite?",
    "Saved \"{name}\"",
    "Failed to save:",
    "Delete layout \"{name}\"?",
    "Deleted",
    "Failed to delete:",
    "Imported. Save to keep the changes.",
    "Cannot read JSON:",
    "Failed to create the image",

    # ---------------------------------------------------------------- server side (PHP)
    "Invalid input.",
    "Layout not found.",
    "Invalid layout name.",
    "Layout is too large.",
    "Layout is not valid JSON.",
    "Too many layouts.",
    "The layout directory is not writable by the web server. See the web server error log.",
    "An internal error occurred. See the web server error log.",
    "Only the owner ({owner}) or a Super admin can change this layout. Use \"Save as\" to keep your own copy.",
    "owner: {user}",
    "\"{name}\" belongs to {user}. Choose another name.",
    "A map named \"{name}\" already exists and was not created by LinkLens. Choose another name.",
    "Cannot delete layout file.",
    "No hosts with template \"LinkLens LLDP by SNMP\" in the selected scope.",
    "No icon images found in Zabbix.",
    "Map \"{name}\": {error}",

    # ---------------------------------------------------------------- CLI
    "{n} difference(s)",
    "wrote {n} rows to {file}",
]

# English text when {n} is 1 (messages whose {n} can be 1; the others, e.g. "Only the first {n} hosts", never are)
ONE = {
    "{n} devices": "{n} device",
    "{n} ports": "{n} port",
    "{n} LLDP connections": "{n} LLDP connection",
    "{n} neighbors not in Zabbix": "{n} neighbor not in Zabbix",
    "{n} problems": "{n} problem",
    "{n} rows": "{n} row",
    "{n} changes": "{n} change",
    "{n} unused ports of {total} (link not up {down}, low traffic {idle}) for {days} days or more":
        "{n} unused port of {total} (link not up {down}, low traffic {idle}) for {days} days or more",
    "{n} physical ports have no usage records (template 7.0-7 or later; the items appear at the next port discovery).":
        "{n} physical port has no usage records (template 7.0-7 or later; the items appear at the next port discovery).",
    "wrote {n} rows to {file}": "wrote {n} row to {file}",
}
