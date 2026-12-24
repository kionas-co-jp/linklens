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
    "Zabbix map generation, JSON export and import of map layouts, CSV export of the port list, comparison with a previous CSV, the cabling change history, the unused port inventory and the detection of new devices are available in LinkLens Pro.",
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
    "Data updated {n} h ago",  # the data of a device is old (more than 2 hours; under 48 hours)
    "Data updated {n} days ago",  # 48 hours or more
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
    "Model",  # the model (product number) of a device: next to the host name, on the map
    "Serial number",
    "Software version",
    "Not registered",
    "No LLDP neighbor information",
    "Connections ({n})",
    "Expand all connections",  # front panel: open the connection list of every device on the page
    "Collapse all connections",
    "Expand all",  # the same, the text of the button (the longer one: its tooltip)
    "Collapse all",
    # front panel: the definition a panel is drawn with, and the button of the editor of the definitions, for Super
    # admins
    "Edit front panel layout",
    "Layout of this host",
    "Layout of the model",
    # the editor of the front panel definitions (linklens_panel_edit.js)
    "Front panel layout",
    # what is done in the panel of the editor, and what that does (pairs)
    "Drag a port",
    "Moves the ports from it to the end of its group",
    "Drag a group name",
    "Moves the group",
    "Click a port",
    "Hides it or starts a new group there",
    "Click a group",
    "Settings of that group only",
    "Applies to",  # what the settings below the panel apply to: one of the two below
    "All groups",  # every group of ports of the panel; the other one is the group selected (its ports)
    "Rows",  # the rows the ports of a group are drawn in
    "Two rows, alternating",  # ports 1, 3, 5 above 2, 4, 6
    "Two rows, first half on top",  # ports 1 to 12 above 13 to 24
    "One row",
    "Chassis",  # the chassis of a front panel: one of the two below
    "One chassis",
    "One per stack member or slot",
    "Gap every N ports",  # column of a number: a gap after every so many ports of a group
    "Start a new chassis with this group",  # checkbox of the group selected in the layout editor
    "Place this group below the group before",  # checkbox: the group is the bottom row under the group before it
    "Merge with the group before",
    "Hide this port",
    "Show this port",
    "Start a new group here",
    "Not on this device",  # a group of the definition of a model, none of whose ports this device has
    "Save for this host only",
    "Save for model {model}",
    "Delete the layout of model {model}? It is used for every device of this model.",
    "Discard the changes?",
    "Port",
    "Neighbor port",

    # ---------------------------------------------------------------- port list; entries of its CSV menu (LinkLens Pro)
    "Filter (host / port / description / neighbor / IP)",
    "Physical ports only",
    "With LLDP neighbor only",
    "Link down only",
    "Export CSV",
    "Load a previously exported CSV (evidence before work) and highlight differences from the current state",
    "Load CSV to compare",
    "Host",
    "Neighbor management IP",
    "Zabbix host",
    "{n} rows",
    "Only the first {n} hosts are shown. Narrow down the hosts with the host group / host filter.",
    "Previous page",
    "Next page",
    "{n} per page",
    "Filter by host name / IP",
    "No hosts match the filter",
    # header of a CSV column (CLI: find)
    "Description (ifAlias)",

    # ---------------------------------------------------------------- tab Changes & inventory: its views (changes and unused ports:
    # LinkLens Pro, the free edition shows them with the Pro notice) and the line below the name of each
    "Changes & inventory",  # the tab: lists to look through and act on (what changed, what Zabbix misses, free ports)
    "Change history",  # view of the tab Changes & inventory: the cabling changes and the new devices in one timeline
    "Cabling changes and new devices, newest first",
    "Switches and routers found by LLDP / CDP",
    "Ports not used for a long time",
    "Close",  # the results of the search of the toolbar (and the dialog of Zabbix map generation, Pro)
    "Unused ports",

    # ---------------------------------------------------------------- map: labels of the lines (display settings)
    "Traffic (bps)",
    "Bandwidth utilization (%)",
    "None",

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
    "Link to layout",  # map: a device / area opens this saved layout when clicked
    "URL",
    "Open front panel",  # map: button in the tooltip of a device kept open by a click
    "Open link",  # map: the same for a device / area with a link (layout or URL)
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
    "L3 view: subnets and the devices in them · click a device for its details, double-click to open its front panel",
    "faded = not in this VLAN / {mis} = VLAN mismatch (only one end, or tagged at one end and untagged at the other)",
    "L3 view: drag to place · drag a line to bend it · these positions are kept apart from the physical view · Shift+click to select several",
    "Reset the positions and bends of the L3 view and arrange it automatically.",
    "Full screen",
    "Exit full screen",
    "Right-click: Zabbix host menu",  # map: tooltip of a Zabbix host
    "No devices to display",
    "Drag to draw a line",
    "Drag to bend",
    "Drag to pan · wheel to zoom · click a device for its details, double-click to open its front panel",
    "Draw line: drag from device to device (Esc to finish)",
    "Drag to place · drag a line to bend it · + to draw a line · Del to delete · double-click to rename · Shift+click to select several",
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
    "Cannot delete layout file.",

    # ---------------------------------------------------------------- port details
    "LAG",
    "Duplex",
    "STP",
    "PoE",
    "Transceiver",
    "Details",

    # ---------------------------------------------------------------- search of the toolbar: where a device is connected; the location history is LinkLens Pro
    "Where is a device connected?",
    "MAC address, IP address or host name",
    "Not found. Searched {tables} MAC address tables, {arp} ARP entries and {nbrs} LLDP / CDP neighbors.",
    "LLDP / CDP neighbors",  # search results: heading of the ports where the device found is an LLDP / CDP neighbor
    "Only the first {n} are shown.",
    "Seen through a neighbor device",
    "Location history",
    "IP address",
    "Addresses on the port",
    "Other ports",
    "Protocol",  # search results: LLDP or CDP

    # ---------------------------------------------------------------- tab Changes & inventory: network devices not in Zabbix (LLDP / CDP)
    "Network devices not in Zabbix",
    "Seen from",
    "Add to Zabbix",
    "Create {n} hosts in Zabbix?",
    "Created {n} hosts.",
    "No such devices.",
    "Template \"{name}\" not found.",
    # register: the SNMP credentials of the switch are not copied (a neighbor announces its own address: anyone on
    # the link can announce any address), the hosts are disabled
    "Added to Data collection > Hosts with the status \"Disabled\" (to monitor a host, set its SNMP credentials or other settings if needed and enable it).",

    # ---------------------------------------------------------------- map: routing neighbors, entries of the export menu
    "Dotted line = routing neighbors (OSPF / BGP), {bad} when the session is not up",
    "Export for draw.io",
    "Router ID",

    # ---------------------------------------------------------------- map: export menu (the exports are LinkLens Pro)
    "Export as Excel workbook",
    "Export",  # the button of the export menu of the map (as "Display" beside it)
    # the CSV menu of the port list: where the workbook (its port management tables) is
    "\"Export as Excel workbook\" in the \"Export\" menu of the Map tab saves the diagram, the device list and a port management table per device as an Excel file.",

    # ---------------------------------------------------------------- map: right-angle lines
    "Line shape",
    "Curved",
    "Right angle",
    "Right-angle lines",

    # ---------------------------------------------------------------- maker of a device from its MAC address (OUI)
    "Vendor",  # a column / row: the maker of the network interface, from the first part of the MAC address
    "Locally administered",  # a MAC address set by the device or its software (no maker), e.g. a random address

    # ---------------------------------------------------------------- the two ends of a link differ (speed, duplex, MTU)
    "{n} mismatched links",
    "The two ends differ in speed or duplex",
    "{mark} = the two ends differ in speed or duplex",  # map legend; {mark} is a sample of the line label
    "The two ends differ: a device between them that does not send LLDP, or auto-negotiation at one end only.",

    # ---------------------------------------------------------------- CLI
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
    "wrote {n} rows to {file}": "wrote {n} row to {file}",
    "Create {n} hosts in Zabbix?": "Create {n} host in Zabbix?",
    "Created {n} hosts.": "Created {n} host.",
    "{n} mismatched links": "{n} mismatched link",
}
