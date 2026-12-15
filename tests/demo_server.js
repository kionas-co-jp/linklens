// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the server of the demo page (tests/build_demo.py writes tests/demo/index.html)
 *
 * The demo page has no Zabbix: the whole mock model (tests/mock_env.py) is in the page, and this script answers the
 * views of the module's actions from it, with the same results as the server (LinkLensViews.php, EndpointFinder,
 * PathTrace, Discovery). tests/test_find.py compares the find / path / discovery parts with the PHP and Python
 * implementations. The views of the Pro features are added by tests/demo_server_pro.js where the page has it.
 *
 * linklens.js calls create(core) when its config has demoData (core: the model and the parts of the page the views
 * share with it, see demo() of linklens.js). Not a module asset: only the demo page loads it.
 */
window.LinkLensDemoServer = (function () {
	'use strict';

	// ------------------------------------------------------------------ addresses, find / path (as the server)
	const ipNum = (ip) => {
		const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip == null ? '' : ip));
		return !m || m.slice(1).some((x) => +x > 255) ? null : ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0;
	};
	const numIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
	const network = (n, len) => (len === 0 ? 0 : (n & (0xffffffff << (32 - len))) >>> 0);
	const macHex = (s) => { const h = String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 ? h : ''; };

	// what a search text is: ['ip', address], ['ipprefix', '10.1.'], ['mac', 4 to 12 hex digits] or ['name', text]
	// (EndpointFinder::classify())
	function classifyQuery(q) {
		q = String(q || '').trim();
		if (ipNum(q) !== null) return ['ip', q];
		if (/^\d{1,3}(\.\d{1,3}){0,2}\.$/.test(q) || /^\d{1,3}(\.\d{1,3}){1,2}$/.test(q)) return ['ipprefix', q.replace(/\.+$/, '') + '.'];
		const hx = q.toLowerCase().replace(/[\s:.\-]/g, '');
		if (/^[0-9a-f]{4,12}$/.test(hx) && (hx.length >= 6 || /[:.\-]/.test(q))) return ['mac', hx];
		return ['name', q];
	}

	// a part of a MAC address (hex digits) in an address (12 hex digits), from the start of an octet: "00:11" is in
	// 00:11:22:33:44:55, not in a0:01:1f:22:33:44 (EndpointFinder::macHasPart())
	function macHasPart(mac, part) {
		for (let i = mac.indexOf(part); i >= 0; i = mac.indexOf(part, i + 1)) if (i % 2 === 0) return true;
		return false;
	}

	// the port has a neighbor other than the device with the address itself (EndpointFinder::throughNeighbor())
	const throughNeighbor = (p, mac) => (p.nbrs || []).some((n) => macHex(n.chassis_id) !== mac && macHex(n.port_id) !== mac);

	// an LLDP / CDP neighbor matches a search: management address (or its start), chassis ID / port ID as a MAC address
	// (or a part of one), a part of its system name (case ignored) or the address of a Zabbix host with that name
	// (EndpointFinder::neighborMatches())
	function neighborMatches(n, kind, value, nameIps) {
		const ip = String(n.mgmt_ip || '');
		if (kind === 'ip' || kind === 'ipprefix') return ip !== '' && (kind === 'ip' ? ip === value : ip.startsWith(value));
		if (kind === 'mac') {
			return [n.chassis_id, n.port_id].some((id) => {
				const hx = macHex(id);
				return hx !== '' && (value.length === 12 ? hx === value : macHasPart(hx, value));
			});
		}
		return String(n.sysname || '').toLowerCase().includes(value.toLowerCase()) || (ip !== '' && nameIps.has(ip));
	}

	// where the demo page keeps the front panel definitions: {"host\n<hostid>" | "model\n<model>": definition}
	const PANELS_KEY = 'linklens.panels.demo';
	// the hosts the user of the demo page has no write permission to (?readonly=<hostid>,...): the others are "editable"
	const READONLY = new Set((new URLSearchParams(location.search).get('readonly') || '').split(',').filter(Boolean));

	const ROUTE_PROTOCOLS = {2: 'connected', 3: 'static', 8: 'RIP', 9: 'IS-IS', 13: 'OSPF', 14: 'BGP', 16: 'EIGRP'};

	// PathTrace::trace(): addrs {hostid: [[ifIndex, address, prefix length]]}, routes {hostid: {r: [[next hop, ifIndex,
	// protocol, type, [prefix, ...]]], trunc}}
	function tracePath(addrs, routes, src, dst) {
		const hids = Object.keys(addrs).sort((a, b) => a - b), owner = new Map(), subnets = new Map();
		hids.forEach((hid) => addrs[hid].forEach(([ifindex, ip, len]) => {
			if (!owner.has(ip)) owner.set(ip, [hid, ifindex]);
			if (len >= 1 && len <= 31) {
				if (!subnets.has(hid)) subnets.set(hid, []);
				subnets.get(hid).push([network(ipNum(ip), len), len, ifindex, ip]);
			}
		}));
		const connected = (hid, ip) => {
			let best = null;
			(subnets.get(hid) || []).forEach((s) => { if (network(ip, s[1]) === s[0] && (best === null || s[1] > best[1])) best = s; });
			return best;
		};
		const sorted = {};
		const route = (hid, ip) => {
			if (!sorted[hid]) {
				const list = [];
				routes[hid].r.forEach((group, g) => group[4].forEach((prefix) => {
					const [net, len] = String(prefix).split('/');
					if (ipNum(net) !== null && /^\d+$/.test(len || '') && +len <= 32) list.push([ipNum(net), +len, g]);
				}));
				sorted[hid] = list.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2]));
			}
			let found = null, same = 0;
			for (const [net, len, g] of sorted[hid]) {
				if (found !== null && len < found[1]) break;
				if (network(ip, len) === net) { found = found || [net, len, g]; same++; }
			}
			if (found === null) return null;
			const group = routes[hid].r[found[2]];
			return [group[0], group[1], group[2], group[3], numIp(found[0]) + '/' + found[1], same];
		};
		const out = {status: 'ok', hops: [], gateways: 1, next: ''};
		const s = ipNum(src), d = ipNum(dst);
		let start = owner.get(src) || null;
		if (start === null) {
			const cands = [];
			subnets.forEach((list, hid) => {
				const c = connected(hid, s);
				if (c !== null) cands.push([-c[1], routes[hid] ? 0 : 1, ipNum(c[3]), hid, c[2]]);
			});
			if (!cands.length) { out.status = 'no_source'; return out; }
			cands.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]) || (a[4] - b[4]));
			out.gateways = cands.filter((c) => c[0] === cands[0][0]).length;
			start = [cands[0][3], cands[0][4]];
		}
		let [hostid, inIf] = start, inIp = src, firstHop = true;
		const seen = new Set();
		for (;;) {
			if (seen.has(hostid) || out.hops.length >= 32) { out.status = 'loop'; break; }
			seen.add(hostid);
			const hop = {hostid, in_ifindex: inIf, in_ip: firstHop ? '' : inIp, out_ifindex: null, next: '', prefix: '', proto: '',
				via: 'local', ecmp: 1, partial: false};
			firstHop = false;
			out.hops.push(hop);
			if (owner.has(dst) && owner.get(dst)[0] === hostid) break;
			const c = connected(hostid, d);
			if (c !== null) {
				Object.assign(hop, {out_ifindex: c[2], prefix: numIp(c[0]) + '/' + c[1], proto: 'connected', via: 'connected'});
				break;
			}
			if (!routes[hostid]) { out.status = 'no_table'; break; }
			hop.partial = routes[hostid].trunc > 0;
			const r = route(hostid, d);
			if (r === null) { out.status = 'no_route'; break; }
			Object.assign(hop, {out_ifindex: r[1] || null, next: r[0], prefix: r[4], proto: ROUTE_PROTOCOLS[r[2]] || String(r[2]),
				via: r[0] === '' ? 'connected' : 'route', ecmp: r[5]});
			if (r[3] === 2 || r[3] === 5) { out.status = 'blackhole'; break; }
			if (r[0] === '') break;
			const next = owner.get(r[0]) || null;
			if (next === null) { out.status = 'unmonitored'; out.next = r[0]; break; }
			if (hop.out_ifindex === null) {
				// a recursive route (ifIndex 0): the interface in the network of the next hop
				const via = connected(hostid, ipNum(r[0]));
				hop.out_ifindex = via ? via[2] : null;
			}
			inIp = r[0];
			[hostid, inIf] = next;
		}
		return out;
	}

	// ------------------------------------------------------------------ the views
	// core: see demo() of linklens.js. Returns the views by name (as api() of linklens.js asks for them).
	function create(core) {
		const {model, tr, natCmp, portState, portUtil, rowsOfHost, searchText, sortValue, cmpValues, FACE_PAGE_SIZES,
			LIST_PAGE_SIZES} = core;

		const views = {
			inScope: (hostid) => model().hosts.some((h) => String(h.hostid) === String(hostid)),

			// one page of rows as Paging::of() (PHP): {rows, page, size} with the size one of sizes (else def)
			pageOf(rows, p, sizes, def) {
				const size = sizes.includes(+p.size) ? +p.size : def;
				const page = Math.max(0, Math.min(+p.page || 0, Math.max(0, Math.ceil(rows.length / size) - 1)));
				return {rows: rows.slice(page * size, (page + 1) * size), page, size};
			},

			summary() {
				const s = {devices: model().hosts.length, ports: 0, up: 0, down: 0, nbr_ports: 0, no_data: 0, problems: 0};
				model().hosts.forEach((h) => {
					if (h.error) { s.no_data++; return; }
					h.ports.forEach((p) => {
						if (!p.show) return;
						// the ports of a switching hub one by one (PortDetails::hubCounts())
						(Array.isArray(p.hub) && p.hub.length >= 2 ? p.hub : [null]).forEach((hs) => {
							s.ports++;
							const st = hs === null || p.admin === 2 ? portState(p) : hs;
							if (st === 'up') s.up++;
							else if (st === 'down') s.down++;
						});
						if (p.nbrs.length) s.nbr_ports++;
						if (p.problem) s.problems++;
					});
				});
				return s;
			},

			face({q = '', page = 0, size = 25, focus}) {
				size = FACE_PAGE_SIZES.includes(+size) ? +size : 25;
				const all = model().hosts, ql = q.trim().toLowerCase();
				let hosts = ql ? all.filter((h) => [h.name, h.host, h.ip].some((v) => String(v || '').toLowerCase().includes(ql))) : all;
				if (focus && all.some((h) => String(h.hostid) === String(focus))) {
					if (!hosts.some((h) => String(h.hostid) === String(focus))) { q = ''; hosts = all; }
					page = Math.floor(hosts.findIndex((h) => String(h.hostid) === String(focus)) / size);
				}
				const shown = views.pageOf(hosts, {page, size}, FACE_PAGE_SIZES, 25);
				const fill = (h) => Object.assign({}, h, {ports: h.ports.map(({in_err, out_err, ...p}) => Object.assign(p, {
					nbrs: p.nbrs.map((n) => Object.assign({}, n, {in_scope: !!(n.hostid && views.inScope(n.hostid))}))}))},
				views.panelOf(h), READONLY.has(String(h.hostid)) ? {} : {editable: true});
				return {hosts: shown.rows.map(fill), total: hosts.length, page: shown.page, size: shown.size, q};
			},

			// the front panel definition a host is drawn with (PanelStore::ofHosts()): the one of the host, else the one of
			// the model of its device; {} without. The demo keeps them in the browser (localStorage: panel_save())
			panelOf(h) {
				const all = JSON.parse(localStorage.getItem(PANELS_KEY) || '{}');
				const model = h.device && h.device.model ? 'model\n' + h.device.model : null;
				const source = all['host\n' + h.hostid] ? 'host' : model && all[model] ? 'model' : null;
				return source ? {panel: {source, def: all[source === 'host' ? 'host\n' + h.hostid : model]}} : {};
			},

			// The front panel definitions (linklens.panel.save / linklens.panel.delete: PanelStore), kept in the browser
			// where panelOf() reads them. What a definition made on the front panel of a host is for
			// (PanelAction::target()): the host, or the model of its device
			panelKey({hostid, scope}) {
				const h = model().hosts.find((x) => String(x.hostid) === String(hostid));
				if (!h || (scope === 'model' && !(h.device && h.device.model))) throw new Error(tr('Not found'));
				return scope === 'model' ? 'model\n' + h.device.model : 'host\n' + h.hostid;
			},

			panel_save(p) {
				const all = JSON.parse(localStorage.getItem(PANELS_KEY) || '{}');
				all[views.panelKey(p)] = JSON.parse(p.panel);
				localStorage.setItem(PANELS_KEY, JSON.stringify(all));
				return {saved: true, source: p.scope};
			},

			panel_delete(p) {
				const all = JSON.parse(localStorage.getItem(PANELS_KEY) || '{}');
				delete all[views.panelKey(p)];
				localStorage.setItem(PANELS_KEY, JSON.stringify(all));
				return {deleted: true};
			},

			port({hostid, ifindex}) {
				const h = model().hosts.find((x) => String(x.hostid) === String(hostid));
				const p = h && h.ports.find((x) => String(x.ifindex) === String(ifindex));
				return {port: p ? {in_err: p.in_err == null ? null : p.in_err, out_err: p.out_err == null ? null : p.out_err} : null};
			},

			matching(f) {
				const q = (f.q || '').trim().toLowerCase();
				return model().hosts.flatMap((h) => (h.error ? [] : rowsOfHost(h, f.physical, views.inScope)))
					.filter((r) => !(f.connected && !r.nbr) && !(f.down && r.oper === 1) && (!q || searchText(r).includes(q)));
			},

			sorted(rows, sort, dir) {
				if (!sort) return rows;
				return rows.map((r, i) => [sortValue(r, sort), i, r])
					.sort((a, b) => (cmpValues(a[0], b[0]) * (+dir || 1)) || (a[1] - b[1])).map((x) => x[2]);
			},

			filterOf: (p) => ({q: p.q || '', physical: +p.physical === 1, connected: +p.connected === 1, down: +p.down === 1}),

			list(p) {
				const rows = views.sorted(views.matching(views.filterOf(p)), p.sort, p.dir);
				const shown = views.pageOf(rows, p, LIST_PAGE_SIZES, 250);
				return {rows: shown.rows, total: rows.length, page: shown.page, size: shown.size};
			},

			graph({bind = []}) {
				const hosts = model().hosts, bound = {};
				bind.forEach((b) => {
					const [hostid, ifindex] = String(b).split(':');
					const h = hosts.find((x) => String(x.hostid) === hostid);
					const p = h && h.ports.find((x) => String(x.ifindex) === ifindex);
					if (p) {
						bound[b] = {name: p.name, in_bps: p.in_bps, out_bps: p.out_bps, util: portUtil(p), speed: p.speed,
							oper: p.oper, problem: !!p.problem};
					}
				});
				const [problems, problemList] = views.problems();
				return {nodes: model().nodes, links: model().links, bound, truncated: !!model().truncated,
					limit: model().limit || 1000, hosts: hosts.map((h) => ({hostid: h.hostid, host: h.host, name: h.name, ip: h.ip,
						problem: h.ports.some((p) => p.problem), error: h.error, vlans: h.vlans == null ? null : h.vlans,
						vlan_names: (h.local && h.local.vlans) || {}, device: h.device || null})), problems, problem_list: problemList,
					// hosts in maintenance: the last host of the demo
					maintenance: hosts.length ? [hosts[hosts.length - 1].hostid] : [],
					mac: true,  // the demo data has the devices from the MAC address tables (shown with the setting)
					l3: model().l3 || {nodes: [], links: []}};
			},

			// Zabbix problems per host and severity and the most severe ones by name (LinkLensViews::graph()): the demo has
			// the template's triggers only, "Link down" (Average) and "High bandwidth usage" (Warning), and a problem of
			// its own on the router
			problems() {
				const out = {}, list = {}, t0 = Math.floor(Date.now() / 1000);
				const add = (hostid, sev, name) => {
					(out[hostid] = out[hostid] || [0, 0, 0, 0, 0, 0])[sev]++;
					(list[hostid] = list[hostid] || []).push([name, sev, false, false, t0]);
				};
				model().hosts.forEach((h) => h.ports.forEach((p) => {
					if (p.problem) add(h.hostid, 3, `Port ${p.name}: Link down`);
					if (portUtil(p) > 80) add(h.hostid, 2, `Port ${p.name}: High bandwidth usage`);
				}));
				model().nodes.filter((n) => n.kind === 'host' && !n.in_scope).slice(0, 1).forEach((n) => add(n.hostid, 4, 'BGP peer down'));
				Object.keys(list).forEach((k) => { list[k] = list[k].sort((a, b) => b[1] - a[1]).slice(0, 5); });
				return [out, list];
			},

			// ---- Find tab of the demo: EndpointFinder / PathTrace / Discovery (PHP) on the tables of the
			// demo data (model.demo: ARP table, Zabbix hosts by address, interface addresses, routing tables, where some
			// addresses were before), the MAC address tables from the ports (port.fdb)
			find({q = ''}) {
				const D = model().demo || {}, arp = D.arp || {};
				const [kind, value] = classifyQuery(q);
				const out = {kind: kind === 'ipprefix' ? 'ip' : kind, results: [], truncated: false, tables: 0,
					arp: Object.keys(arp).length, neighbors: [], nbr_truncated: false, nbrs: 0};
				if (value === '') return out;
				const zbxHost = (ip) => {
					const zh = ip && (D.zbx_hosts || []).find((h) => h.ips.includes(ip));
					return zh ? {hostid: String(zh.hostid), name: zh.name} : null;
				};
				let wanted = null;
				const nameIps = new Set();
				if (kind === 'ip' || kind === 'ipprefix') {
					wanted = new Set(Object.keys(arp).filter((m) => (kind === 'ip' ? arp[m] === value : arp[m].startsWith(value))));
				}
				else if (kind === 'name') {
					const v = value.toLowerCase();
					(D.zbx_hosts || []).filter((h) => h.name.toLowerCase().includes(v) || h.host.toLowerCase().includes(v))
						.forEach((h) => h.ips.forEach((ip) => { if (ip) nameIps.add(ip); }));
					wanted = new Set(Object.keys(arp).filter((m) => nameIps.has(arp[m])));
				}
				else if (value.length === 12) wanted = new Set([value]);
				const tables = model().hosts.filter((h) => h.ports.some((p) => p.fdb)).sort((a, b) => a.hostid - b.hostid);
				out.tables = tables.length;
				const hits = new Map();
				if (wanted === null || wanted.size) {
					tables.forEach((h) => h.ports.filter((p) => p.fdb).sort((a, b) => a.ifindex - b.ifindex).forEach((p) => {
						(p.fdb.macs || []).forEach((mac) => {
							if (wanted !== null ? !wanted.has(mac) : !macHasPart(mac, value)) return;
							if (!hits.has(mac) && hits.size >= 100) { out.truncated = true; return; }
							if (!hits.has(mac)) hits.set(mac, []);
							hits.get(mac).push({hostid: String(h.hostid), switch: h.name, ifindex: p.ifindex, port: String(p.name),
								alias: p.alias || '', pvid: p.pvid == null ? null : p.pvid, count: p.fdb.n, uplink: throughNeighbor(p, mac)});
						});
					}));
				}
				hits.forEach((rows, mac) => {
					rows.sort((a, b) => (a.uplink - b.uplink) || (a.count - b.count) || (a.hostid - b.hostid) || (a.ifindex - b.ifindex));
					const ip = arp[mac] || '';
					const others = rows.slice(1).map(({alias, pvid, ...o}) => o);
					out.results.push(Object.assign({mac: mac.match(/../g).join(':'), ip, host: zbxHost(ip)},
						rows[0], {others: others.slice(0, 5), others_more: Math.max(0, others.length - 5)}));
				});
				out.results.sort((a, b) => ((a.ip === '') - (b.ip === '')) || ((ipNum(a.ip) || 0) - (ipNum(b.ip) || 0)) ||
					(a.mac < b.mac ? -1 : a.mac > b.mac ? 1 : 0));
				// the ports with a matching LLDP / CDP neighbor, in hostid and ifIndex order (EndpointFinder::neighborRows())
				model().hosts.slice().sort((a, b) => a.hostid - b.hostid).forEach((h) => h.ports.filter((p) => (p.nbrs || []).length)
					.sort((a, b) => a.ifindex - b.ifindex).forEach((p) => p.nbrs.forEach((n) => {
						out.nbrs++;
						if (!neighborMatches(n, kind, value, nameIps)) return;
						if (out.neighbors.length >= 100) { out.nbr_truncated = true; return; }
						const ip = n.mgmt_ip || '';
						out.neighbors.push({hostid: String(h.hostid), switch: h.name, ifindex: p.ifindex, port: String(p.name),
							alias: p.alias || '', name: n.sysname || '', chassis_id: n.chassis_id || '', port_id: n.port_id || '',
							port_desc: n.port_desc || '', ip, proto: n.proto || 'lldp', host: ip ? zbxHost(ip) : null});
					})));
				return out;
			},

			path({src = '', dst = ''}) {
				const D = model().demo || {};
				src = String(src).trim();
				dst = String(dst).trim();
				if (ipNum(src) === null || ipNum(dst) === null) throw new Error(tr('Enter two IPv4 addresses.'));
				const out = tracePath(D.addrs || {}, D.routes || {}, src, dst);
				out.hops.forEach((hop) => {
					const h = model().hosts.find((x) => String(x.hostid) === hop.hostid);
					const name = (ix) => { const p = ix != null && h && h.ports.find((x) => x.ifindex === ix); return p ? String(p.name) : ''; };
					Object.assign(hop, {name: h ? h.name : '', in_port: name(hop.in_ifindex), out_port: name(hop.out_ifindex)});
				});
				return Object.assign(out, {src, dst, src_at: views.find({q: src}).results[0] || null,
					dst_at: views.find({q: dst}).results[0] || null, routers: Object.keys(D.addrs || {}).length,
					tables: Object.keys(D.routes || {}).length, generated: model().generated});
			},

			// devices found by LLDP / CDP that are not in Zabbix, have an IPv4 management address and announce a bridge or
			// a router, but no phone or station (as Discovery::isCandidate); switches and routers first, then access points
			// and hosts that announce a MAC address as port ID (as Discovery::listedLater), each by address
			discover() {
				const found = new Map(), later = new Map();
				model().hosts.forEach((h) => h.ports.forEach((p) => p.nbrs.forEach((n) => {
					const caps = n.caps || [];
					if (n.hostid != null || ipNum(n.mgmt_ip) === null || !caps.some((c) => c === 'bridge' || c === 'router')
						|| caps.some((c) => c === 'phone' || c === 'station')) return;
					if (!found.has(n.mgmt_ip)) {
						later.set(n.mgmt_ip, caps.includes('wlan') || n.port_subtype === 3 ? 1 : 0);
						found.set(n.mgmt_ip, {ip: n.mgmt_ip, name: n.sysname || '', chassis_id: n.chassis_id || '', caps: n.caps,
							descr: n.sys_desc || '', proto: n.proto || 'lldp', from_hostid: String(h.hostid), from: h.name,
							from_port: String(p.name), seen: 0});
					}
					found.get(n.mgmt_ip).seen++;
				})));
				const rows = Array.from(found.values())
					.sort((a, b) => (later.get(a.ip) - later.get(b.ip)) || (ipNum(a.ip) - ipNum(b.ip)));
				return {rows, truncated: false, generated: model().generated};
			},

			ports({hostid}) {
				const h = model().hosts.find((x) => String(x.hostid) === String(hostid));
				return {ports: (h ? h.ports : []).map((p) => ({ifindex: p.ifindex, name: p.name, show: p.show ? 1 : 0}))
					.sort((a, b) => natCmp(a.name, b.name))};
			}
		};

		return views;
	}

	return {create, tracePath, classifyQuery, macHasPart, macHex};
})();
