<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Access, LayoutAccess, LayoutStore, UserError};

/**
 * POST (CSRF protected): save a shared layout. Requires "Create and edit maps";
 * an existing layout can only be overwritten by its owner or a Super admin.
 * "base_updated": the version the browser loaded, "seen": the ids of the entries it was sent of that version (the
 * layout it saves is the one it loaded). The entries of the stored version it was not sent stay as they are, and
 * "skipped" in the answer names the entries sent that were not saved (LayoutStore::save()).
 */
class LinkLensLayoutSave extends LayoutChangeAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'name' =>			'required|string|not_empty',
			'layout' =>			'required|string|not_empty',
			'base_updated' =>	'int32',
			'force' =>			'in 0,1',
			'seen' =>			'string'
		]);
	}

	protected function doAction(): void {
		try {
			$output = (new LayoutStore())->save([
				'name' => trim($this->getInput('name')),
				'layout' => $this->getInput('layout'),
				'base_updated' => (int) $this->getInput('base_updated', 0),
				'force' => $this->getInput('force', 0) == 1,
				'seen' => $this->hasInput('seen') ? $this->getInput('seen') : null
			], Access::user(), LayoutAccess::viewer());
			$output['skipped'] = (object) $output['skipped'];
		}
		catch (UserError $e) {
			$output = $e->getCode() === UserError::CONFLICT
				? ['error' => ['code' => 'conflict', 'updated_by' => $e->getMessage(), 'messages' => ['conflict']]]
				: ['error' => ['code' => self::errorCode($e), 'messages' => [$e->getMessage()]]];
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output);
	}
}
