<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - discovery along LLDP / CDP: the neighbors of the monitored switches that are
 * not hosts in Zabbix, and their registration as hosts with the template.
 *
 * A candidate is a neighbor that is a switch or a router (LLDP / CDP capability bridge or router), has an IPv4
 * management address and is not resolved to a Zabbix host (chassis ID, name, address: resolveNeighbors()). The list
 * has the switches and routers first, then the access points and the hosts with a virtual switch (listedLater()), each
 * by address: a data center can have hundreds of hypervisors, which would fill the list before the switches. It is
 * registered as a disabled host with the template "LinkLens LLDP by SNMP", an SNMP interface at its management
 * address, and the host groups and proxy of the switch that sees it. Zabbix checks the permissions (host.create needs
 * write access to the host groups). Mirrors discover() / register() of cli/linklens_cli.py.
 *
 * The SNMP credentials of the switch are not copied: the address is what the neighbor announces, and any device on an
 * access port could announce an address of its own to collect them. The interface has the SNMP version and port of
 * the switch, the community {$SNMP_COMMUNITY} (resolved on the template / globally, as for any host) or SNMPv3 without
 * a security name; the host is disabled, so nothing is sent until an administrator has checked its SNMP settings and
 * enabled it.
 */

namespace Modules\LinkLens\Lib;

use API;

final class Discovery {

	public const TEMPLATE = 'LinkLens LLDP by SNMP';
	/** Candidates listed at most. */
	public const LIST_MAX = 500;
	/** Hosts registered by one request at most. */
	public const REGISTER_MAX = 100;
	/** Characters of a technical host name at most (what Zabbix takes). */
	private const HOST_NAME_MAX = 128;
	/** A neighbor is a candidate when it announces a bridge or a router, but not a phone or a station: an IP phone
	 * with a PC port announces a bridge too. Access points and hypervisors (virtual switch) stay candidates. */
	private const CAPS = ['bridge', 'router'];
	private const ENDPOINT_CAPS = ['phone', 'station'];
	/** Macros copied from the host that sees the neighbor: the LinkLens ones that are not secret (the API does not
	 * return their value) and hold no credentials (the options of the Cisco MAC address table can carry SNMPv3
	 * passphrases). */
	private const MACRO_PATTERN = '/^\{\$LINKLENS\.(?!CISCO\.FDB\.OPTIONS[:}])[A-Z0-9_.]*(:.*)?\}$/';

	private LinkLensRepository $repo;
	private array $scope;
	private array $stats;

	public function __construct(LinkLensRepository $repo, array $scope, array $stats) {
		$this->repo = $repo;
		$this->scope = $scope;
		$this->stats = $stats;
	}

	/**
	 * A neighbor is a candidate: not a Zabbix host (nor the switch itself, hearing its own frames), a switch or router,
	 * with an IPv4 management address.
	 */
	public static function isCandidate(array $nbr): bool {
		return ($nbr['hostid'] ?? null) === null
			&& empty($nbr['self'])
			&& self::hostAddress((string) ($nbr['mgmt_ip'] ?? ''))
			&& array_intersect(self::CAPS, is_array($nbr['caps'] ?? null) ? $nbr['caps'] : [])
			&& !array_intersect(self::ENDPOINT_CAPS, $nbr['caps']);
	}

	/**
	 * An IPv4 address a device can be monitored at: not 0.0.0.0/8, loopback, link-local, multicast, reserved or
	 * broadcast (any device can announce any address in LLDP / CDP; a host made with such an address would make the
	 * Zabbix server poll itself or a cloud metadata address). As host_address() of the CLI.
	 */
	public static function hostAddress(string $ip): bool {
		if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
			return false;
		}
		[$a, $b] = array_map('intval', explode('.', $ip));

		return $a !== 0 && $a !== 127 && $a < 224 && !($a === 169 && $b === 254);
	}

	/** A candidate that is listed after the switches and routers: an access point (capability WLAN), or a host that
	 * announces a MAC address as port ID (LLDP port ID subtype 3: the virtual switch of ESXi, lldpd on a Linux
	 * hypervisor; switches and routers announce an interface name). */
	public static function listedLater(array $nbr): bool {
		return in_array('wlan', is_array($nbr['caps'] ?? null) ? $nbr['caps'] : [], true)
			|| (int) ($nbr['port_subtype'] ?? 0) === 3;
	}

	/**
	 * The candidates, switches and routers first, then the others (listedLater()), each by address: ['rows' => [...], 'truncated' => more than LIST_MAX]
	 *   row: ['ip', 'name' (system name), 'chassis_id', 'caps', 'descr' (system description), 'proto', 'from_hostid',
	 *         'from' (host that sees it), 'from_port', 'seen' (ports that see it)]
	 */
	public function candidates(): array {
		$found = [];
		$later = [];
		foreach ($this->neighbors() as [$hostid, $entry, $port, $nbr]) {
			if (!self::isCandidate($nbr)) {
				continue;
			}
			$later[$nbr['mgmt_ip']] ??= self::listedLater($nbr);
			$found[$nbr['mgmt_ip']] ??= ['ip' => $nbr['mgmt_ip'], 'name' => (string) ($nbr['sysname'] ?? ''),
				'chassis_id' => (string) ($nbr['chassis_id'] ?? ''), 'caps' => array_values($nbr['caps']),
				'descr' => (string) ($nbr['sys_desc'] ?? ''), 'proto' => (string) ($nbr['proto'] ?? 'lldp'),
				'from_hostid' => (string) $hostid, 'from' => (string) $entry['name'],
				'from_port' => (string) $port['name'], 'seen' => 0
			];
			$found[$nbr['mgmt_ip']]['seen']++;
		}
		uksort($found, static fn(string $a, string $b): int => [$later[$a], (int) sprintf('%u', ip2long($a))]
			<=> [$later[$b], (int) sprintf('%u', ip2long($b))]
		);

		return ['rows' => array_slice(array_values($found), 0, self::LIST_MAX),
			'truncated' => count($found) > self::LIST_MAX
		];
	}

	/**
	 * The LLDP / CDP neighbors the hosts of the scope see, with the Zabbix host each one is (resolveNeighbors()), one
	 * after another: [hostid, host entry, port, neighbor].
	 */
	private function neighbors(): iterable {
		foreach (LinkLensRepository::batches($this->scope, $this->stats, false) as $batch) {
			$entries = $this->repo->entries($batch, 'none');
			$this->repo->resolveNeighbors($entries, LinkLensRepository::chassisIndex($this->stats), $this->scope);
			foreach ($entries as $hostid => $entry) {
				foreach ($entry['ports'] as $port) {
					foreach ($port['nbrs'] as $nbr) {
						yield [$hostid, $entry, $port, $nbr];
					}
				}
			}
		}
	}

	/** A technical host name from a system name (the characters Zabbix allows), else from the address. */
	public static function hostName(string $sysname, string $ip): string {
		$name = trim(preg_replace('/[^0-9A-Za-z._\- ]+/', '-', $sysname), '-. ');
		// cut, then trimmed again: a cut name must not end with a blank, a dot or a hyphen either
		$name = rtrim(substr($name, 0, self::HOST_NAME_MAX), '-. ');

		return $name !== '' ? $name : 'device-'.$ip;
	}

	/**
	 * The host.create parameters of a candidate ($row of candidates()), disabled, with the host groups, proxy and the
	 * LinkLens macros (MACRO_PATTERN) of the switch that sees it ($source: host.get of that switch with its host groups,
	 * interfaces and macros), and an SNMP interface at the candidate's address with the SNMP version and port of the
	 * switch, without its credentials (SNMPv2c, port 161 when the switch has no SNMP interface).
	 */
	private static function hostOf(array $row, array $source, string $templateid): array {
		$snmp = null;
		foreach ($source['interfaces'] ?? [] as $interface) {
			if ($interface['type'] == INTERFACE_TYPE_SNMP && ($snmp === null || $interface['main'] == 1)) {
				$snmp = $interface;
			}
		}
		$snmp ??= ['port' => '161', 'details' => ['version' => 2, 'bulk' => 1]];
		$details = array_intersect_key($snmp['details'], array_flip(['version', 'bulk', 'max_repetitions']));
		if ((int) $details['version'] === 3) {
			$details['securitylevel'] = 0;	// noAuthNoPriv, no security name
		}
		else {
			$details['community'] = '{$SNMP_COMMUNITY}';
		}
		$macros = [];
		foreach ($source['macros'] ?? [] as $macro) {
			if ($macro['type'] == ZBX_MACRO_TYPE_TEXT && preg_match(self::MACRO_PATTERN, $macro['macro'])) {
				$macros[] = ['macro' => $macro['macro'], 'value' => $macro['value'], 'description' => $macro['description']];
			}
		}
		$host = [
			'host' => self::hostName($row['name'], $row['ip']),
			'status' => HOST_STATUS_NOT_MONITORED,
			'groups' => array_map(static fn(array $g): array => ['groupid' => $g['groupid']], $source['hostgroups'] ?? []),
			'interfaces' => [[
				'type' => INTERFACE_TYPE_SNMP, 'main' => 1, 'useip' => 1, 'ip' => $row['ip'], 'dns' => '',
				'port' => $snmp['port'], 'details' => $details
			]],
			'templates' => [['templateid' => $templateid]],
			'macros' => $macros,
			'monitored_by' => $source['monitored_by'] ?? ZBX_MONITORED_BY_SERVER,
			'tags' => [['tag' => 'linklens', 'value' => 'discovered']],
			'description' => 'LinkLens: '.$row['proto'].' neighbor of '.$row['from'].' ('.$row['from_port'].').'
		];
		if ($host['monitored_by'] == ZBX_MONITORED_BY_PROXY) {
			$host['proxyid'] = $source['proxyid'];
		}
		elseif ($host['monitored_by'] == ZBX_MONITORED_BY_PROXY_GROUP) {
			$host['proxy_groupid'] = $source['proxy_groupid'];
		}

		return $host;
	}

	/**
	 * The addresses of a request that one call registers: [the first REGISTER_MAX different address strings, the
	 * number of the others]. What is no string is no address.
	 */
	public static function requested(array $ips): array {
		$ips = array_values(array_unique(array_filter($ips, 'is_string')));

		return [array_slice($ips, 0, self::REGISTER_MAX), max(0, count($ips) - self::REGISTER_MAX)];
	}

	/**
	 * Registers candidates as disabled hosts (hostOf(); by address: only current candidates are accepted, whatever the
	 * request says).
	 *
	 * @param array $ips  management addresses
	 *
	 * @return array ['created' => [['hostid', 'name', 'ip', 'from'], ...], 'errors' => [message, ...], 'left_out' =>
	 *               addresses of the request not looked at (those after the first REGISTER_MAX: requested())]
	 */
	public function register(array $ips): array {
		[$ips, $left_out] = self::requested($ips);
		$out = ['created' => [], 'errors' => [], 'left_out' => $left_out];
		$rows = array_column($this->candidates()['rows'], null, 'ip');
		$wanted = array_values(array_intersect_key($rows, array_flip($ips)));
		if (!$wanted) {
			return $out;
		}
		$template = API::Template()->get(['output' => ['templateid'], 'filter' => ['host' => self::TEMPLATE]]);
		if (!$template) {
			throw new UserError(I18n::t('Template "{name}" not found.', ['name' => self::TEMPLATE]));
		}
		$sources = API::Host()->get([
			'output' => ['hostid', 'monitored_by', 'proxyid', 'proxy_groupid'],
			'hostids' => array_values(array_unique(array_column($wanted, 'from_hostid'))),
			'selectHostGroups' => ['groupid'],
			'selectInterfaces' => ['type', 'main', 'useip', 'ip', 'dns', 'port', 'details'],
			'selectMacros' => ['macro', 'value', 'type', 'description'],
			'preservekeys' => true
		]);

		foreach ($wanted as $row) {
			$host = self::hostOf($row, $sources[$row['from_hostid']] ?? [], (string) $template[0]['templateid']);
			$result = API::Host()->create($host);
			if (!$result) {
				// most often: the name is taken by a host this user cannot see, or no write access to the groups
				$messages = function_exists('get_and_clear_messages') ? array_column(get_and_clear_messages(), 'message') : [];
				$out['errors'][] = $row['ip'].': '.($messages ? implode(' ', $messages) : 'host.create failed');
				continue;
			}
			$out['created'][] = ['hostid' => (string) $result['hostids'][0], 'name' => $host['host'], 'ip' => $row['ip'],
				'from' => $row['from']
			];
		}

		return $out;
	}
}
