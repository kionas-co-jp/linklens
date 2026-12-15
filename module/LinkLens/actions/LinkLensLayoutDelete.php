<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\{Access, I18n, LayoutStore, UserError};

class LinkLensLayoutDelete extends JsonAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput(['name' => 'required|string|not_empty']);
	}

	protected function checkPermissions(): bool {
		return parent::checkPermissions()
			&& $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS);
	}

	protected function doAction(): void {
		try {
			$output = (new LayoutStore())->delete(trim($this->getInput('name')), Access::user())
				? ['deleted' => true]
				: ['error' => ['messages' => [I18n::t('Cannot delete layout file.')]]];
		}
		catch (\Throwable $e) {
			$output = ['error' => [
				'code' => $e instanceof UserError && $e->getCode() == 403 ? 'forbidden' : 'error',
				'messages' => [UserError::publicMessage($e)]
			]];
		}

		$this->respondJson($output);
	}
}
