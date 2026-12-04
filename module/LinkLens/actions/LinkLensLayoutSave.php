<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\{Access, LayoutStore, UserError};

/**
 * POST (CSRF protected): save a shared layout. Requires "Create and edit maps";
 * an existing layout can only be overwritten by its owner or a Super admin.
 */
class LinkLensLayoutSave extends JsonAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'name' =>			'required|string|not_empty',
			'layout' =>			'required|string|not_empty',
			'base_updated' =>	'int32',
			'force' =>			'in 0,1'
		]);
	}

	protected function checkPermissions(): bool {
		return parent::checkPermissions()
			&& $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS);
	}

	protected function doAction(): void {
		try {
			$output = (new LayoutStore())->save(
				trim($this->getInput('name')),
				$this->getInput('layout'),
				Access::user(),
				(int) $this->getInput('base_updated', 0),
				$this->getInput('force', 0) == 1,
				[Access::class, 'readableHosts'],
				static fn(array $scope, bool $mac): array =>
					Access::visibleNeighbors($scope['groupids'], $scope['hostids'], $mac),
				static fn(array $scope): array => Access::visibleSubnets($scope['groupids'], $scope['hostids'])
			);
		}
		catch (UserError $e) {
			$output = $e->getCode() == 409
				? ['error' => ['code' => 'conflict', 'updated_by' => $e->getMessage(), 'messages' => ['conflict']]]
				: ['error' => ['code' => $e->getCode() == 403 ? 'forbidden' : 'error', 'messages' => [$e->getMessage()]]];
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output);
	}
}
