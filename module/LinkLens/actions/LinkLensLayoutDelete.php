<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Access, I18n, LayoutStore, UserError};

/** POST (CSRF protected): delete a shared layout. Requires "Create and edit maps"; only its owner or a Super admin. */
class LinkLensLayoutDelete extends LayoutChangeAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput(['name' => 'required|string|not_empty']);
	}

	protected function doAction(): void {
		try {
			$output = (new LayoutStore())->delete(trim($this->getInput('name')), Access::user())
				? ['deleted' => true]
				: ['error' => ['messages' => [I18n::t('Cannot delete layout file.')]]];
		}
		catch (\Throwable $e) {
			$output = ['error' => ['code' => self::errorCode($e), 'messages' => [UserError::publicMessage($e)]]];
		}

		$this->respondJson($output);
	}
}
