<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\Discovery;

/**
 * Discovery along LLDP / CDP (lib/Discovery.php): the neighbors of the hosts in scope that are switches or routers and
 * not hosts in Zabbix. Read only, with the permissions of the user. In both editions.
 */
class LinkLensDiscover extends JsonAction {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id'
		]);
	}

	protected function doAction(): void {
		$this->respondData(function (): array {
			$views = $this->scopeViews();

			return (new Discovery($views->repository(), $views->scopeHosts(), $views->statsAll()))->candidates();
		});
	}
}
