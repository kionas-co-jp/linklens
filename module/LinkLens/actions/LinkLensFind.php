<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\EndpointFinder;

/**
 * Search box of the module page: the switch ports where the devices matching a MAC address, an IP address or a Zabbix
 * host name are connected, from the MAC address tables, the ARP tables and the LLDP / CDP neighbors
 * (lib/EndpointFinder.php). Read only, with the permissions of the user.
 */
class LinkLensFind extends JsonAction {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'q' =>			'string'
		]);
	}

	protected function doAction(): void {
		$this->respondData(function (): array {
			$views = $this->scopeViews();

			return (new EndpointFinder($views->repository(), $views->scopeHosts(), $views->statsAll()))
				->find($this->getInput('q', ''));
		});
	}
}
