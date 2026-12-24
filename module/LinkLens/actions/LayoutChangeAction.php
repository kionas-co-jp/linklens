<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\UserError;

/**
 * Base of the actions that change a shared layout of the map (LinkLensLayoutSave, LinkLensLayoutDelete; POST, CSRF
 * protected). A layout is shown to every user, so the user needs "Create and edit maps" in the role; a stored layout
 * is changed only by its owner or a Super admin (LayoutStore).
 */
abstract class LayoutChangeAction extends JsonAction {

	protected function checkPermissions(): bool {
		return parent::checkPermissions()
			&& $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS);
	}

	/** "code" of the error answered for an exception: "forbidden" when the user is not the owner, else "error". */
	protected static function errorCode(\Throwable $e): string {
		return $e instanceof UserError && $e->getCode() === UserError::FORBIDDEN ? 'forbidden' : 'error';
	}
}
