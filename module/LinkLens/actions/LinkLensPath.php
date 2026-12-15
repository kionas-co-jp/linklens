<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{EndpointFinder, I18n, L3Topology, LinkLensViews, PathTrace, UserError};

/**
 * Path between two IPv4 addresses through the routers / L3 switches in scope (lib/PathTrace.php), with the names
 * of the devices and interfaces of the hops, and the switch ports of the two addresses (lib/EndpointFinder.php).
 * Read only, with the permissions of the user.
 */
class LinkLensPath extends JsonAction {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'src' =>		'required|string',
			'dst' =>		'required|string'
		]);
	}

	protected function doAction(): void {
		$this->respondData(fn(): array => $this->path(trim($this->getInput('src')), trim($this->getInput('dst'))));
	}

	/** The path from $src to $dst, the switch ports of the two addresses and how many routers / tables were used. */
	private function path(string $src, string $dst): array {
		foreach ([$src, $dst] as $ip) {
			if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
				throw new UserError(I18n::t('Enter two IPv4 addresses.'));
			}
		}
		$views = $this->scopeViews();
		$scope = $views->scopeHosts();
		[$addrs, $routes] = self::routingData($scope);
		$output = (new PathTrace($addrs, $routes))->trace($src, $dst);
		$output['hops'] = self::namedHops($output['hops'], $views, $scope);

		$finder = new EndpointFinder($views->repository(), $scope);

		return $output + ['src' => $src, 'dst' => $dst, 'src_at' => $finder->find($src, false)['results'][0] ?? null,
			'dst_at' => $finder->find($dst, false)['results'][0] ?? null, 'routers' => count($addrs), 'tables' => count($routes)
		];
	}

	/** The interface addresses and the routing tables of the hosts in scope: [addresses, routing tables]. */
	private static function routingData(array $scope): array {
		$addrs = [];
		$routes = [];
		foreach (array_chunk(array_map('strval', array_keys($scope)), 500) as $chunk) {
			$addrs += L3Topology::ipAddresses($chunk);
			$routes += L3Topology::routeTables($chunk);
		}

		return [$addrs, $routes];
	}

	/** The hops with the names of their devices ("name") and of their interfaces ("in_port", "out_port"). */
	private static function namedHops(array $hops, LinkLensViews $views, array $scope): array {
		$hosts = array_intersect_key($scope, array_flip(array_column($hops, 'hostid')));
		$names = [];		// hostid => ifIndex => port name
		foreach ($hosts ? $views->repository()->entries($hosts, 'none') : [] as $hostid => $entry) {
			$names[$hostid] = array_column($entry['ports'], 'name', 'ifindex');
		}
		foreach ($hops as &$hop) {
			$hop['name'] = (string) ($scope[$hop['hostid']]['name'] ?? '');
			foreach (['in', 'out'] as $side) {
				$ifindex = $hop[$side.'_ifindex'];
				$hop[$side.'_port'] = $ifindex === null ? '' : (string) ($names[$hop['hostid']][$ifindex] ?? '');
			}
		}
		unset($hop);

		return $hops;
	}
}
