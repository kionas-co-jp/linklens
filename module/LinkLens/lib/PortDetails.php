<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - port details (template 7.0-11).
 *
 * Link aggregation, duplex, spanning tree state, PoE, MTU and optical levels per port, the PoE power sources of the
 * device (template 7.0-19), and the VLANs of Cisco IOS (no
 * Q-BRIDGE-MIB), from the JSON items the template fills with walks of their own: "linklens.portx", "linklens.hub"
 * (the ports of the switching hubs of Yamaha RTX, template 7.0-13), "linklens.dom" and "linklens.cisco.vlan" (each
 * {"ports": {"<ifIndex>": {...}}}). LinkLensRepository adds them to the ports of
 * the port table. Mirrors port_details() / apply_details() of cli/linklens_cli.py and the same fields of the demo
 * data.
 * The device itself (template 7.0-11): model, serial number, software version from "linklens.device" (device()); the
 * serial number from "linklens.device.serial" since template 7.0-13.
 */

namespace Modules\LinkLens\Lib;

use API;

final class PortDetails {

	/** The items, in the order they are applied (a later one wins field by field). */
	public const KEYS = ['linklens.portx', 'linklens.hub', 'linklens.dom', 'linklens.cisco.vlan'];

	/** The model, serial number and software version of the device. */
	public const DEVICE_KEY = 'linklens.device';

	/** The serial number of the device (template 7.0-13: the walk of the serial numbers may fail on its own). */
	public const SERIAL_KEY = 'linklens.device.serial';

	public const DUPLEX = [2 => 'half', 3 => 'full'];
	public const STP = [2 => 'blocking', 3 => 'listening', 4 => 'learning', 5 => 'forwarding', 6 => 'broken'];
	public const POE = [1 => 'disabled', 2 => 'searching', 3 => 'delivering', 4 => 'fault', 5 => 'test', 6 => 'fault'];
	public const HUB = [0 => 'unknown', 1 => 'up', 2 => 'down'];
	/** pethMainPseOperStatus of a PoE power source (template 7.0-19). */
	public const PSE = [0 => 'unknown', 1 => 'on', 2 => 'off', 3 => 'faulty'];
	/** ifMtu taken (template/src/portx.js MTU_MIN / MTU_MAX). */
	public const MTU_MIN = 64;
	public const MTU_MAX = 65535;
	/** PoE power sources of a device at most (one per stack member or module). */
	public const PSE_MAX = 64;
	/** ifType of the ports that the MTU of the device ("mtu" of linklens.portx) is of: Ethernet, link aggregation. */
	public const MTU_TYPES = [6, 62, 69, 117, 161];

	/** Ports of a built-in switching hub (template/src/portx.js HUB_MAX). */
	public const HUB_MAX = 64;

	/** The item of the switching hubs of Yamaha RTX (template 7.0-13). */
	public const HUB_KEY = 'linklens.hub';

	/**
	 * Length of the tagged VLANs ("10,20,30-40"): every other VLAN ID listed one by one is about 10,000 characters.
	 * Longer, or other characters: not VLANs the template wrote, left out.
	 */
	public const TAG_MAX = 16384;

	/** Characters at most of the name of a link aggregation, of a transceiver and of a VLAN. */
	public const LAG_MAX = 64;
	public const XCVR_MAX = 40;
	public const VLAN_NAME_MAX = 32;
	/** Characters at most of the texts of the device: model and software version; product name; serial number and
	 * description. */
	public const MODEL_MAX = 64;
	public const PRODUCT_MAX = 80;
	public const DESCR_MAX = 200;
	/** Chassis of a stack counted at most. */
	public const MEMBERS_MAX = 999;
	/** Watts of a PoE power source at most: more is no power a device has. */
	public const PSE_WATTS_MAX = 1000000;

	/**
	 * The details of the hosts' ports.
	 *
	 * @return array  hostid => ['ports' => [ifIndex => fields (see fields())], 'vlans' => [VLAN ID => name],
	 *                 'device' => device() (when the host has it), 'mtu' => the MTU of most of its Ethernet ports and
	 *                 link aggregations (those with another one have their own "mtu"), 'poe' => poe() (both from
	 *                 linklens.portx, template 7.0-19, when it has them)]
	 */
	public static function tables(array $hids): array {
		if (!$hids) {
			return [];
		}
		$items = API::Item()->get([
			'output' => ['hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'filter' => ['key_' => array_merge(self::KEYS, [self::DEVICE_KEY, self::SERIAL_KEY])],
			'monitored' => true
		]);
		$out = self::devices($items);
		$order = array_flip(self::KEYS);
		$items = array_filter($items, static fn(array $item): bool => array_key_exists($item['key_'], $order));
		usort($items, static fn(array $a, array $b): int => $order[$a['key_']] <=> $order[$b['key_']]);
		foreach ($items as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (is_array($json) && is_array($json['ports'] ?? null) && $item['lastclock'] > 0) {
				$out[$item['hostid']] = self::withItem($out[$item['hostid']] ?? ['ports' => [], 'vlans' => []],
					$item['key_'], $json
				);
			}
		}

		return $out;
	}

	/**
	 * The devices of the hosts from the items DEVICE_KEY and SERIAL_KEY: hostid => ['ports' => [], 'vlans' => [],
	 * 'device' => device()]. The serial number of its own item, else the one of linklens.device (a template before
	 * 7.0-13).
	 */
	private static function devices(array $items): array {
		$out = [];
		$serials = [];
		foreach ($items as $item) {
			if ($item['key_'] !== self::DEVICE_KEY && $item['key_'] !== self::SERIAL_KEY) {
				continue;
			}
			$json = json_decode((string) $item['lastvalue'], true);
			if (!is_array($json) || $item['lastclock'] <= 0) {
				continue;
			}
			if ($item['key_'] === self::SERIAL_KEY) {
				$serial = self::text($json, 'serial', self::DESCR_MAX);
				if ($serial !== '') {
					$serials[$item['hostid']] = $serial;
				}
				continue;
			}
			$device = self::device($json);
			if ($device !== null) {
				$out[$item['hostid']] = ($out[$item['hostid']] ?? ['ports' => [], 'vlans' => []]) + ['device' => $device];
			}
		}
		foreach ($serials as $hostid => $serial) {
			if (isset($out[$hostid]['device'])) {
				$out[$hostid]['device']['serial'] = $serial;
			}
		}

		return $out;
	}

	/**
	 * The details of a host ($host: 'ports', 'vlans', ...) with those of one item ($key, its value $json): the fields
	 * of the item win over those the host has, field by field; the MTU of the device and its PoE power sources from
	 * linklens.portx.
	 */
	private static function withItem(array $host, string $key, array $json): array {
		if ($key === 'linklens.portx') {
			if (is_int($json['mtu'] ?? null) && $json['mtu'] >= self::MTU_MIN && $json['mtu'] <= self::MTU_MAX) {
				$host['mtu'] = $json['mtu'];
			}
			$poe = self::poe($json);
			if ($poe !== null) {
				$host['poe'] = $poe;
			}
		}
		foreach ($json['ports'] as $ifindex => $raw) {
			if (is_array($raw) && ctype_digit((string) $ifindex)) {
				$host['ports'][(int) $ifindex] = self::fields($raw) + ($host['ports'][(int) $ifindex] ?? []);
			}
		}
		foreach (is_array($json['vlans'] ?? null) ? $json['vlans'] : [] as $vid => $name) {
			$name = ctype_digit((string) $vid) && is_string($name) ? self::cut($name, self::VLAN_NAME_MAX) : '';
			if ($name !== '') {
				$host['vlans'][(string) $vid] = $name;
			}
		}

		return $host;
	}

	/** A text of an item value without control characters, at most $max characters. */
	private static function cut(string $text, int $max): string {
		return mb_substr(LinkLensRepository::text($text), 0, $max, 'UTF-8');
	}

	/** The text $raw[$key] without control characters and blanks around it, at most $max characters; '' without one. */
	private static function text(array $raw, string $key, int $max): string {
		return is_string($raw[$key] ?? null) ? self::cut(trim(LinkLensRepository::text($raw[$key])), $max) : '';
	}

	/**
	 * A port of one of the items as port fields (only those it has):
	 *   lag       name of the link aggregation the port is a member of
	 *   duplex    'half' | 'full'
	 *   stp       'blocking' | 'listening' | 'learning' | 'forwarding' | 'broken'
	 *   poe       ['status' => 'disabled' | 'searching' | 'delivering' | 'fault' | 'test', 'class' => 0..4 | null,
	 *             'watts' => float | null]
	 *   rx_dbm, tx_dbm  optical receive / transmit power
	 *   xcvr      the transceiver ("1000BaseLX SFP") or fiber connector ("LC") the device reports (template 7.0-12),
	 *             at most 40 characters without control characters
	 *   hub       the link states of the ports of a built-in switching hub that is this one interface (Yamaha RTX,
	 *             template 7.0-13), in the order of their numbers: 'up' | 'down' | 'unknown'; 2 to HUB_MAX ports
	 *   pvid, tagged_vlans  as in the port table (Cisco); tagged_vlans: VLAN IDs and ranges only, at most TAG_MAX
	 *             characters
	 *   mtu       IF-MIB ifMtu when it is not the MTU of the device (template 7.0-19)
	 */
	public static function fields(array $raw): array {
		$out = [];
		$lag = is_string($raw['lag'] ?? null) ? self::cut($raw['lag'], self::LAG_MAX) : '';
		if ($lag !== '') {
			$out['lag'] = $lag;
		}
		if (is_int($raw['dx'] ?? null) && array_key_exists($raw['dx'], self::DUPLEX)) {
			$out['duplex'] = self::DUPLEX[$raw['dx']];
		}
		if (is_int($raw['stp'] ?? null) && array_key_exists($raw['stp'], self::STP)) {
			$out['stp'] = self::STP[$raw['stp']];
		}
		$poe = self::portPoe($raw['poe'] ?? null);
		if ($poe !== null) {
			$out['poe'] = $poe;
		}
		foreach (['rx' => 'rx_dbm', 'tx' => 'tx_dbm'] as $from => $to) {
			$v = $raw[$from] ?? null;
			if ((is_int($v) || is_float($v)) && $v >= -60 && $v <= 30) {
				$out[$to] = round($v, 1);
			}
		}
		if (is_string($raw['x'] ?? null)) {
			$x = trim(mb_substr(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', $raw['x']) ?? '', 0, self::XCVR_MAX));
			if ($x !== '') {
				$out['xcvr'] = $x;
			}
		}
		$hub = $raw['hub'] ?? null;
		if (is_array($hub) && $hub === array_values($hub) && count($hub) >= 2 && count($hub) <= self::HUB_MAX) {
			$out['hub'] = array_map(
				static fn($state): string => self::HUB[is_int($state) && array_key_exists($state, self::HUB) ? $state : 0],
				$hub
			);
		}
		if (is_int($raw['mtu'] ?? null) && ($raw['mtu'] === 0 || ($raw['mtu'] >= self::MTU_MIN && $raw['mtu'] <= self::MTU_MAX))) {
			$out['mtu'] = $raw['mtu']; // 0: the device reports junk there
		}
		if (is_int($raw['pvid'] ?? null) && $raw['pvid'] >= 1 && $raw['pvid'] <= Vlans::MAX) {
			$out['pvid'] = $raw['pvid'];
		}
		if (is_string($raw['tag'] ?? null) && strlen($raw['tag']) <= self::TAG_MAX
				&& preg_match('/^[\d,\- ]*\z/', $raw['tag'])) {
			$out['tagged_vlans'] = $raw['tag'];
		}

		return $out;
	}

	/** The PoE state of a port ("poe" of a port of linklens.portx: [status, class, watts]), null without a status. */
	private static function portPoe($poe): ?array {
		if (!is_array($poe) || !is_int($poe[0] ?? null) || !array_key_exists($poe[0], self::POE)) {
			return null;
		}
		$class = $poe[1] ?? null;
		$watts = $poe[2] ?? null;

		return [
			'status' => self::POE[$poe[0]],
			'class' => is_int($class) && $class >= 0 && $class <= 8 ? $class : null,
			'watts' => (is_int($watts) || is_float($watts)) && $watts > 0 && $watts < 1000 ? round($watts, 1) : null
		];
	}

	/**
	 * The PoE power sources of linklens.portx (template 7.0-19), null without one:
	 *   sources  [['group' => pethMainPseGroupIndex, 'power' => rated power (W), 'used' => power used (W), 'status' =>
	 *            'on' | 'off' | 'faulty' | 'unknown', 'pct' => the share of the rated power used (%, one decimal)], ...]
	 *   power, used  the sums of the sources (W)
	 *   pct      the highest share of a source (%): a stack member whose power source is full refuses power to its
	 *            ports while the others still have some
	 */
	public static function poe(array $json): ?array {
		$sources = [];
		foreach (is_array($json['pse'] ?? null) ? array_slice($json['pse'], 0, self::PSE_MAX) : [] as $row) {
			if (!is_array($row) || !is_int($row[0] ?? null) || !is_int($row[1] ?? null) || $row[1] <= 0
					|| $row[1] > self::PSE_WATTS_MAX || !is_int($row[2] ?? null) || $row[2] < 0
					|| $row[2] > self::PSE_WATTS_MAX) {
				continue;
			}
			$sources[] = ['group' => $row[0], 'power' => $row[1], 'used' => $row[2],
				'status' => self::PSE[is_int($row[3] ?? null) && array_key_exists($row[3], self::PSE) ? $row[3] : 0],
				'pct' => round($row[2] * 100 / $row[1], 1)
			];
		}
		if (!$sources) {
			return null;
		}

		return ['sources' => $sources, 'power' => array_sum(array_column($sources, 'power')),
			'used' => array_sum(array_column($sources, 'used')), 'pct' => max(array_column($sources, 'pct'))
		];
	}

	/**
	 * Counts of the shown ports of a port table as the front panel draws them (the summary): the ports of a built-in
	 * switching hub one by one, each with its link state ('unknown': neither up nor down; all of them when the
	 * interface is administratively down), the other ports as they are. The same states as
	 * LinkLensRepository::tableStats().
	 *
	 * @param array $ports  the ports of the port table
	 * @param array $hubs   ifIndex => the link states of the ports of its hub (the field "hub" of fields())
	 *
	 * @return array  ['ports' => .., 'up' => .., 'down' => .., 'admin_down' => ..]
	 */
	public static function hubCounts(array $ports, array $hubs): array {
		$s = ['ports' => 0, 'up' => 0, 'down' => 0, 'admin_down' => 0];
		foreach ($ports as $port) {
			if (empty($port['show'])) {
				continue;
			}
			$hub = $hubs[(int) ($port['ifindex'] ?? 0)] ?? null;
			foreach (is_array($hub) && count($hub) >= 2 ? $hub : [null] as $state) {
				$oper = $state === null ? ($port['oper'] ?? null) : (['up' => 1, 'down' => 2][$state] ?? 4);
				$s['ports']++;
				if (($port['admin'] ?? null) === 2) {
					$s['admin_down']++;
				}
				elseif ($oper === 1) {
					$s['up']++;
				}
				elseif (in_array($oper, [2, 6, 7], true)) {
					$s['down']++;
				}
			}
		}

		return $s;
	}

	/**
	 * The device of "linklens.device" (template/src/device.js), null when it says nothing:
	 *   model    the model (product number), '' when not found
	 *   name     the product name when it says more than the model, else ''
	 *   members  the chassis in a stack or virtual chassis (1 without)
	 *   serial, version  serial number and software version, '' when not found
	 *   descr    the first line of sysDescr
	 */
	public static function device(array $raw): ?array {
		$out = [
			'model' => self::text($raw, 'model', self::MODEL_MAX),
			'name' => self::text($raw, 'name', self::PRODUCT_MAX),
			'members' => is_int($raw['members'] ?? null) && $raw['members'] > 1
				? min($raw['members'], self::MEMBERS_MAX)
				: 1,
			'serial' => self::text($raw, 'serial', self::DESCR_MAX),
			'version' => self::text($raw, 'version', self::MODEL_MAX),
			'descr' => self::text($raw, 'descr', self::DESCR_MAX)
		];

		return $out['model'] === '' && $out['descr'] === '' ? null : $out;
	}

	/**
	 * A port of the port table with its details. The VLANs only where the port table has none (devices with
	 * Q-BRIDGE-MIB have them there).
	 */
	public static function apply(array $port, array $fields): array {
		foreach (['pvid', 'tagged_vlans'] as $vlan) {
			if (array_key_exists($vlan, $fields) && ($port[$vlan] ?? null) !== null) {
				unset($fields[$vlan]);
			}
		}

		return $fields + $port;
	}
}
