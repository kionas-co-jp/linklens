<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - current user and host permissions for the layout store.
 */

namespace Modules\LinkLens\Lib;

use API, CWebUser;

class Access {

	/** @return array ['userid' => string, 'username' => string, 'super' => bool] */
	public static function user(): array {
		return [
			'userid' => (string) (CWebUser::$data['userid'] ?? ''),
			'username' => (string) (CWebUser::$data['username'] ?? ''),
			'super' => CWebUser::getType() == USER_TYPE_SUPER_ADMIN
		];
	}

	/** The guest user (not logged in, e.g. a public dashboard): not shown the names of other users. */
	public static function isGuest(): bool {
		return CWebUser::isGuest();
	}

	/**
	 * Hostids (of $hostids) whose entries of a layout the current user may see: the hosts they can read, for a Super
	 * admin every one. Zabbix tells a host that was deleted from one the user cannot read for nobody else, and a device
	 * drawn by hand stays on the map when the host it was bound to is deleted.
	 */
	public static function layoutHosts(array $hostids): array {
		return self::user()['super'] ? array_map('strval', array_values($hostids)) : self::readableHosts($hostids);
	}

	/** Hostids (of $hostids) the current user can read; API::Host()->get applies the user's permissions. */
	public static function readableHosts(array $hostids): array {
		if (!$hostids) {
			return [];
		}

		return array_map('strval', array_keys(API::Host()->get([
			'output' => ['hostid'],
			'hostids' => array_values($hostids),
			'preservekeys' => true
		])));
	}

	/** Hostids (of $hostids) the current user has write permission to (a Super admin: all of them). */
	public static function writableHosts(array $hostids): array {
		if (!$hostids) {
			return [];
		}

		return array_map('strval', array_keys(API::Host()->get([
			'output' => ['hostid'],
			'hostids' => array_values($hostids),
			'editable' => true,
			'preservekeys' => true
		])));
	}

	/**
	 * Devices not in Zabbix (node ids => true) the current user can see on the map of these host groups / hosts: the
	 * LLDP / CDP neighbors ("x:...") of the hosts this user can read that the map shows
	 * (LinkLensRepository::mapScope()); with $mac also the devices of their MAC address tables ("m:<address>").
	 */
	public static function visibleNeighbors(array $groupids, array $hostids, bool $mac = false): array {
		return (new LinkLensRepository())->neighborNodeIds(self::mapHosts($groupids, $hostids), $mac);
	}

	/**
	 * Subnets of the L3 view ("<network>/<length>" => true) the current user can see on the map of these host groups /
	 * hosts: those the hosts this user can read that the map shows have addresses in.
	 */
	public static function visibleSubnets(array $groupids, array $hostids): array {
		return L3Topology::subnetIds(self::mapHosts($groupids, $hostids));
	}

	/**
	 * The hosts of these host groups / hosts the current user can read that the map shows
	 * (LinkLensRepository::mapScope()); kept for the request (a layout can need both its neighbors and its subnets).
	 */
	private static function mapHosts(array $groupids, array $hostids): array {
		static $last = [null, []];
		$key = json_encode([array_values($groupids), array_values($hostids)]);
		if ($last[0] !== $key) {
			$repo = new LinkLensRepository();
			$scope = $repo->scope($groupids, $hostids);
			$last = [$key, LinkLensRepository::mapScope($scope, $repo->stats($scope), LinkLensViews::GRAPH_LIMIT)];
		}

		return $last[1];
	}
}
