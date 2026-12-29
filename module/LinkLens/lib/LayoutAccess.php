<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - what a user may see of a shared map layout.
 * A layout (LayoutStore) is shared by all users, but its entries are about hosts: an entry bound to a host the user
 * cannot read is not sent to them (redact()), and neither are those about devices not in Zabbix (LLDP / CDP
 * neighbors, devices from the MAC address tables) and subnets (L3 view) that only such hosts see. When the user
 * saves the layout, the entries they could not see are kept from the stored version (mergeHidden()): those hidden
 * from them now, and those their browser was not sent when it loaded the layout (seen()), which the user has not
 * seen even when they could by now (a neighbor that is back, other hosts on the page).
 * The entries name what they are about in their ids: idRefs(), extRefs(), netRef().
 */

namespace Modules\LinkLens\Lib;

class LayoutAccess {

	/** The lists whose entries redact() can remove (custom devices, custom lines), besides the LayoutSanitizer::MAPS. */
	private const REDACTED_LISTS = ['custom_nodes', 'custom_links'];

	/**
	 * Hostids an entry refers to: node "h:<id>", link "h:<id>/i3|x:..../n...", line of the L3 view
	 * "l3:h:<id>|<cidr>", subnet of one place "net:<cidr>|h:<id>" / "l3:<cidr>|h:<id>" (a subnet used in several
	 * places, named after a device of the place: L3Topology::graph()), the devices on a port of a host
	 * "g:<id>:<ifindex>" (a group from its MAC address table, and the lines to it: MacTables::devices()),
	 * routing neighbors of the L3 view "rt|<protocol>|h:<id>|h:<id>", custom node hostid, binds.
	 */
	private static function idRefs(string $id): array {
		preg_match_all('/(?:^|^l3:|\|)(?:h:(\d+)|g:(\d+):\d+)(?=\/|\||$)/', $id, $m);

		return array_values(array_filter(array_merge($m[1], $m[2]), 'strlen'));
	}

	/**
	 * Devices not in Zabbix an entry refers to: an LLDP / CDP neighbor "x:<hash>" (link ".../i3|x:<hash>/n...",
	 * "l3:x:<hash>|...") or a device from the MAC address tables "m:<address>" (link ".../i3|m:<address>/m...").
	 */
	private static function extRefs(string $id): array {
		preg_match_all('/(?:^|^l3:|\|)(x:[0-9a-f]+|m:[0-9a-f]{12})(?=\/|\||$)/', $id, $m);

		return $m[1];
	}

	/**
	 * Subnet an entry of the L3 view is about: node "net:<network>/<length>", line "l3:<network>/<length>" (two devices
	 * joined directly) or "l3:<node>|<network>/<length>", the first two with "|<node>" when the subnet is used in
	 * several places (that device is checked as the other hosts / neighbors: idRefs(), extRefs()); null for the other
	 * entries.
	 */
	private static function netRef(string $id): ?string {
		return preg_match('/^(?:net:|l3:(?:.*?\|)?)(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2})(?:\|(?:h:\d+|x:[0-9a-f]+|m:[0-9a-f]{12}|g:\d+:\d+))?$/D',
			$id, $m
		) ? $m[1] : null;
	}

	/** Whether a layout refers to subnets of the L3 view (then redact() needs the subnets the user can see). */
	public static function hasNetRefs(array $layout): bool {
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				if (self::netRef((string) $id) !== null) {
					return true;
				}
			}
		}

		return false;
	}

	/** Whether a layout refers to devices not in Zabbix (then redact() needs those the user can see). */
	public static function hasExtRefs(array $layout): bool {
		foreach (self::layoutExtRefs($layout) as $ref) {
			return true;
		}

		return false;
	}

	/**
	 * Whether a layout refers to devices from the MAC address tables ("m:<address>": the devices the user can see
	 * are then needed with those, Access::visibleNeighbors()).
	 */
	public static function hasMacRefs(array $layout): bool {
		foreach (self::layoutExtRefs($layout) as $ref) {
			if (strncmp($ref, 'm:', 2) === 0) {
				return true;
			}
		}

		return false;
	}

	/** Every reference of a layout to a device not in Zabbix (extRefs()): entry ids, line ends, area members. */
	private static function layoutExtRefs(array $layout): \Generator {
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				yield from self::extRefs((string) $id);
			}
		}
		foreach ($layout['custom_links'] ?? [] as $l) {
			yield from self::extRefs((string) ($l['a'] ?? ''));
			yield from self::extRefs((string) ($l['b'] ?? ''));
		}
		foreach ($layout['areas'] ?? [] as $a) {
			foreach ($a['members'] ?? [] as $m) {
				yield from self::extRefs((string) $m);
			}
		}
	}

	/** All hostids referenced by a layout. */
	public static function hostRefs(array $layout): array {
		// a set (hostid => true): a list merged entry by entry would be copied for each of thousands of entries
		$ids = [];
		$add = static function (string $ref) use (&$ids): void {
			foreach (self::idRefs($ref) as $id) {
				$ids[$id] = true;
			}
		};
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				$add((string) $id);
			}
		}
		foreach ($layout['custom_nodes'] ?? [] as $n) {
			if (($n['hostid'] ?? '') !== '') {
				$ids[(string) $n['hostid']] = true;
			}
		}
		foreach ($layout['custom_links'] ?? [] as $l) {
			$add((string) ($l['a'] ?? ''));
			$add((string) ($l['b'] ?? ''));
			if (is_array($l['bind'] ?? null)) {
				$ids[(string) $l['bind']['hostid']] = true;
			}
		}
		foreach ($layout['areas'] ?? [] as $a) {
			foreach ($a['members'] ?? [] as $m) {
				$add((string) $m);
			}
		}

		return array_map('strval', array_keys($ids));
	}

	/**
	 * Remove every entry bound to a host that is not in $readable (hostid => true): node / link overrides,
	 * custom devices bound to the host (label, note, IP) and custom lines bound to it or attached to removed devices.
	 * With $ext ("x:" / "m:" node id => true: the devices not in Zabbix the user can see, Access::visibleNeighbors()),
	 * also every entry about another device not in Zabbix (an LLDP / CDP neighbor, or a device from the MAC address
	 * tables, seen only by hosts the user cannot read): its overrides, the lines attached to it and its area
	 * memberships. null: devices not in Zabbix are not checked.
	 * With $nets ("<network>/<length>" => true: the subnets of the L3 view the user can see, Access::visibleSubnets()),
	 * also every entry of the L3 view about another subnet (one only hosts the user cannot read have addresses in): its
	 * position and the lines to it. null: subnets are not checked.
	 */
	public static function redact(array $layout, array $readable, ?array $ext = null, ?array $nets = null): array {
		$shown = static fn(string $ref): bool => self::refShown($ref, $readable, $ext, $nets);
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				if (!$shown((string) $id)) {
					unset($layout[$key][$id]);
				}
			}
		}
		$removed = [];
		$layout['custom_nodes'] = array_values(array_filter($layout['custom_nodes'] ?? [],
			static function (array $n) use ($readable, &$removed): bool {
				if (($n['hostid'] ?? '') !== '' && !self::hostsReadable([(string) $n['hostid']], $readable)) {
					$removed[(string) $n['id']] = true;

					return false;
				}

				return true;
			}
		));
		$layout['custom_links'] = array_values(array_filter($layout['custom_links'] ?? [],
			static fn(array $l): bool => !array_key_exists((string) $l['a'], $removed)
				&& !array_key_exists((string) $l['b'], $removed)
				&& $shown((string) $l['a']) && $shown((string) $l['b'])
				&& (!is_array($l['bind'] ?? null) || self::hostsReadable([(string) $l['bind']['hostid']], $readable))
		));
		foreach ($layout['areas'] ?? [] as $i => $a) {
			if (is_array($a['members'] ?? null)) {
				$layout['areas'][$i]['members'] = array_values(array_filter($a['members'],
					static fn($m): bool => !array_key_exists((string) $m, $removed) && $shown((string) $m)
				));
			}
		}

		return $layout;
	}

	/** Every one of the hosts $ids is in $readable (hostid => true). */
	private static function hostsReadable(array $ids, array $readable): bool {
		foreach ($ids as $id) {
			if (!array_key_exists($id, $readable)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * An entry (node / link id, line end, area member) is shown: its hosts readable, its neighbors not in Zabbix and
	 * its subnet visible ($readable, $ext, $nets as in redact()).
	 */
	private static function refShown(string $ref, array $readable, ?array $ext, ?array $nets): bool {
		if (!self::hostsReadable(self::idRefs($ref), $readable)) {
			return false;
		}
		if ($nets !== null) {
			$net = self::netRef($ref);
			if ($net !== null && !array_key_exists($net, $nets)) {
				return false;
			}
		}
		if ($ext !== null) {
			foreach (self::extRefs($ref) as $x) {
				if (!array_key_exists($x, $ext)) {
					return false;
				}
			}
		}

		return true;
	}

	/** @param callable $readable  fn(array $hostids): array */
	public static function readableSet(array $hostids, callable $readable): array {
		return $hostids ? array_fill_keys(array_map('strval', $readable($hostids)), true) : [];
	}

	/**
	 * What the current user can see (Access), as shownTo() and LayoutStore::save() take it:
	 * 'readable' => fn(array $hostids): array  the hostids they can read (Access::layoutHosts()),
	 * 'neighbors' => fn(array $scope, bool $mac): array  the devices not in Zabbix on the map of the hosts $scope
	 *     (['groupids' => [..], 'hostids' => [..]]; $mac: with those from the MAC address tables), node id => true,
	 * 'subnets' => fn(array $scope): array  the subnets of the L3 view there, "<network>/<length>" => true.
	 */
	public static function viewer(): array {
		return [
			'readable' => [Access::class, 'layoutHosts'],
			'neighbors' => static fn(array $scope, bool $mac): array =>
				Access::visibleNeighbors($scope['groupids'], $scope['hostids'], $mac),
			'subnets' => static fn(array $scope): array => Access::visibleSubnets($scope['groupids'], $scope['hostids'])
		];
	}

	/**
	 * A layout as a user ($viewer: viewer()) may see it on the map of the hosts $scope: redact(), with the devices not
	 * in Zabbix and the subnets checked when the layout refers to any.
	 */
	public static function shownTo(array $layout, array $scope, array $viewer): array {
		[$ext, $nets] = self::visibleRefs([$layout], $scope, $viewer);

		return self::redact($layout, self::readableSet(self::hostRefs($layout), $viewer['readable']), $ext, $nets);
	}

	/**
	 * The devices not in Zabbix ($ext) and the subnets ($nets) a user ($viewer: viewer(); 'neighbors' / 'subnets' null:
	 * not checked) can see on the map of the hosts $scope, as redact() takes them: [$ext, $nets]. Each is asked for
	 * (API reads) only when one of $layouts (null: no layout) refers to any, and not again when $known ([$ext, $nets]
	 * of a call before) has it; null: not asked.
	 */
	public static function visibleRefs(array $layouts, array $scope, array $viewer, array $known = [null, null]): array {
		$layouts = array_filter($layouts, 'is_array');
		$any = static fn(string $has): bool => (bool) array_filter($layouts, [self::class, $has]);
		[$ext, $nets] = $known;
		if ($ext === null && ($viewer['neighbors'] ?? null) !== null && $any('hasExtRefs')) {
			$ext = $viewer['neighbors']($scope, $any('hasMacRefs'));
		}
		if ($nets === null && ($viewer['subnets'] ?? null) !== null && $any('hasNetRefs')) {
			$nets = $viewer['subnets']($scope);
		}

		return [$ext, $nets];
	}

	/**
	 * The ids of the entries a browser was sent of a layout (redact()ed for its user), as the browser tells them when
	 * it saves that layout: {"nodes": [id, ...], "links": [...], "l3_nodes": [...], "l3_links": [...],
	 * "custom_nodes": [...], "custom_links": [...], "areas": {area id: [member id, ...]}}; a key left out: none.
	 * Returned as sets: key => [id => true], 'areas' => [area id => [member id => true]].
	 * What it says is not trusted: mergeHidden() only keeps more of the stored version for it.
	 *
	 * @throws UserError  when it is not of this form, or lists more ids than a layout has entries
	 */
	public static function seen(array $src): array {
		$seen = [];
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			$seen[$key] = self::idSet($src[$key] ?? [], LayoutSanitizer::MAP_ENTRIES_MAX);
		}
		foreach (self::REDACTED_LISTS as $key) {
			$seen[$key] = self::idSet($src[$key] ?? [], LayoutSanitizer::LIST_ENTRIES_MAX);
		}
		$areas = $src['areas'] ?? [];
		if (!is_array($areas) || count($areas) > LayoutSanitizer::LIST_ENTRIES_MAX) {
			throw new UserError(I18n::t('Invalid input.'));
		}
		$seen['areas'] = [];
		foreach ($areas as $id => $members) {
			$seen['areas'][(string) $id] = self::idSet($members, LayoutSanitizer::AREA_MEMBERS_MAX);
		}

		return $seen;
	}

	/**
	 * A list of at most $max ids (strings of 1 to LayoutSanitizer::ID_MAX bytes) as a set: id => true.
	 *
	 * @throws UserError
	 */
	private static function idSet($ids, int $max): array {
		$valid = is_array($ids) && count($ids) <= $max;
		foreach ($valid ? $ids : [] as $id) {
			$valid = $valid && is_string($id) && $id !== '' && strlen($id) <= LayoutSanitizer::ID_MAX;
		}
		if (!$valid) {
			throw new UserError(I18n::t('Invalid input.'));
		}

		return array_fill_keys($ids, true);
	}

	/** A layout without the entries a browser was not sent ($seen: seen()): those of redact(), by their ids. */
	private static function onlySeen(array $layout, array $seen): array {
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			$layout[$key] = array_intersect_key($layout[$key] ?? [], $seen[$key]);
		}
		foreach (self::REDACTED_LISTS as $key) {
			$layout[$key] = array_values(array_filter($layout[$key] ?? [],
				static fn(array $item): bool => array_key_exists((string) $item['id'], $seen[$key])
			));
		}
		foreach ($layout['areas'] ?? [] as $i => $a) {
			if (is_array($a['members'] ?? null)) {
				$sent = $seen['areas'][(string) $a['id']] ?? [];
				$layout['areas'][$i]['members'] = array_values(array_filter($a['members'],
					static fn($m): bool => array_key_exists((string) $m, $sent)
				));
			}
		}

		return $layout;
	}

	/**
	 * Saving: the user may not write entries about hosts they cannot read (or neighbors not in Zabbix / subnets they
	 * cannot see: $ext, $nets as in redact()), and must not delete or replace the entries of the stored version that
	 * they have not seen: those hidden from them now and, with $seen (seen(): the entries their browser was sent of
	 * that version), every other one. null: only those hidden from them now.
	 * Returns ['layout' => the layout to save, 'skipped' => the ids of the entries of $incoming that are not saved as
	 * the user sent them (notSaved())].
	 *
	 * @param callable $readable  fn(array $hostids): array
	 *
	 * @throws UserError  when the entries of the user and the ones kept for them are more than a layout holds
	 */
	public static function mergeHidden(array $incoming, ?array $current, callable $readable, ?array $ext = null,
			?array $nets = null, ?array $seen = null): array {
		$ok = self::readableSet(array_values(array_unique(array_merge(self::hostRefs($incoming),
			$current !== null ? self::hostRefs($current) : []
		))), $readable);
		$writable = self::redact($incoming, $ok, $ext, $nets);
		$merged = $writable;
		if ($current !== null) {
			$shown = self::redact($current, $ok, $ext, $nets);
			if ($seen !== null) {
				$shown = self::onlySeen($shown, $seen);
			}
			$merged = self::withHiddenMembers(self::withHiddenEntries($writable, $current, $shown), $current, $shown);
			if (LayoutSanitizer::exceedsLimits($merged)) {
				$merged['nodes'] = self::withoutOldPlaces($merged['nodes'], $writable['nodes']);
			}
			self::assertFits($merged);
		}

		return ['layout' => $merged, 'skipped' => self::notSaved($incoming, $writable, $merged)];
	}

	/** $incoming with the entries and the custom devices / lines of $current that are not in $shown. */
	private static function withHiddenEntries(array $incoming, array $current, array $shown): array {
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach (array_diff_key($current[$key] ?? [], $shown[$key] ?? []) as $id => $item) {
				$incoming[$key][$id] = $item;
			}
		}
		// the entries hidden from the user stay as they are: an entry of the same id sent by the user (who never saw
		// that id) does not replace or delete them, and is left out
		foreach (self::REDACTED_LISTS as $key) {
			$shown_ids = array_fill_keys(array_map('strval', array_column($shown[$key], 'id')), true);
			$hidden = array_values(array_filter($current[$key] ?? [],
				static fn(array $item): bool => !array_key_exists((string) $item['id'], $shown_ids)
			));
			if ($hidden) {
				$hidden_ids = array_fill_keys(array_map('strval', array_column($hidden, 'id')), true);
				$incoming[$key] = array_merge(array_values(array_filter($incoming[$key],
					static fn(array $item): bool => !array_key_exists((string) $item['id'], $hidden_ids)
				)), $hidden);
			}
		}

		return $incoming;
	}

	/**
	 * The entries $nodes without those not in $keep that are only the place of a device from the MAC address tables:
	 * every device that was ever connected leaves one, and the user who saves cannot delete what they are not shown.
	 */
	private static function withoutOldPlaces(array $nodes, array $keep): array {
		return array_filter($nodes, static fn(array $entry, $id): bool => strncmp((string) $id, 'm:', 2) !== 0
			|| array_key_exists($id, $keep) || array_diff_key($entry, ['x' => 0, 'y' => 0]) !== [], ARRAY_FILTER_USE_BOTH);
	}

	/** $incoming with the area members of $current that are not in $shown: members of the same area, when it is kept. */
	private static function withHiddenMembers(array $incoming, array $current, array $shown): array {
		$hidden_members = [];
		foreach ($current['areas'] ?? [] as $i => $a) {
			$hidden = array_diff($a['members'] ?? [], $shown['areas'][$i]['members'] ?? []);
			if ($hidden) {
				$hidden_members[(string) $a['id']] = $hidden;
			}
		}
		foreach ($incoming['areas'] ?? [] as $i => $a) {
			if (is_array($a['members'] ?? null) && array_key_exists((string) $a['id'], $hidden_members)) {
				$incoming['areas'][$i]['members'] = array_values(array_unique(array_merge($a['members'],
					$hidden_members[(string) $a['id']]
				)));
			}
		}

		return $incoming;
	}

	/**
	 * The ids of the entries of $sent (a layout as its user sent it) that are not saved as sent: not in $writable
	 * (redact()ed: the user cannot see what the entry is about now), or not so in $saved, the layout saved for it (the
	 * stored entry of that id, which the user has not seen, was kept). [key => [id, ...]] of the maps and of the
	 * custom devices / lines, a key only with ids. The browser takes these entries as not seen (seen()).
	 * It tells the user nothing of the stored version that loading it again would not: an entry they cannot see now
	 * is named whether or not, and with whatever content, one is stored.
	 */
	private static function notSaved(array $sent, array $writable, array $saved): array {
		$out = [];
		foreach (array_keys(LayoutSanitizer::MAPS) as $key) {
			foreach ($sent[$key] ?? [] as $id => $entry) {
				if (!array_key_exists($id, $writable[$key] ?? []) || ($saved[$key][$id] ?? null) !== $entry) {
					$out[$key][] = (string) $id;
				}
			}
		}
		foreach (self::REDACTED_LISTS as $key) {
			$may = array_fill_keys(array_map('strval', array_column($writable[$key] ?? [], 'id')), true);
			$kept = array_column($saved[$key] ?? [], null, 'id');
			foreach ($sent[$key] ?? [] as $item) {
				if (!array_key_exists((string) $item['id'], $may) || ($kept[$item['id']] ?? null) !== $item) {
					$out[$key][] = (string) $item['id'];
				}
			}
		}

		return $out;
	}

	/**
	 * The entries of the user and those hidden from them fit together: a layout with more would lose the last ones
	 * when it is read, so it is refused as a whole.
	 *
	 * @throws UserError
	 */
	private static function assertFits(array $layout): void {
		if (LayoutSanitizer::exceedsLimits($layout)) {
			throw new UserError(I18n::t('Layout is too large.'));
		}
	}
}
