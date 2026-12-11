<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\Discovery;

/**
 * Registers neighbors found by the discovery along LLDP / CDP as Zabbix hosts with the template (lib/Discovery.php;
 * POST, CSRF protected). For users who may edit hosts (role: Data collection > Hosts); Zabbix checks the write access
 * to the host groups. In both editions.
 */
class LinkLensRegister extends JsonAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'ips' =>		'required|array'
		]);
	}

	protected function checkPermissions(): bool {
		return $this->getUserType() >= USER_TYPE_ZABBIX_ADMIN
			&& $this->checkAccess(CRoleHelper::UI_CONFIGURATION_HOSTS);
	}

	protected function doAction(): void {
		$this->respondData(function (): array {
			$views = $this->scopeViews();

			// what is no address string is left out there
			return (new Discovery($views->repository(), $views->scopeHosts(), $views->statsAll()))
				->register((array) $this->getInput('ips'));
		});
	}
}
